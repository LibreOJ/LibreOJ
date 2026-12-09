#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <string>
#include <system_error>

#include <testlib.h>
#include <napi.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <cstdio>

#include "integers.h"
#include "floats.h"
#include "lines.h"
#include "binary.h"

// Node.js does some clean-ups with atexit(), we need to register another atexit() handler
// in the child process to be called before Node.js's handler to exit immediately.
void preventNodejsCleanup() {
    fflush(stderr);
    _exit(0);
}

int openVerifiedRegularFile(const std::string &path, const char *label) {
    int fd = open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) {
        fprintf(stderr, "FAIL Failed to open %s file safely: %s\n", label, std::strerror(errno));
        fflush(stderr);
        _exit(0);
    }

    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        fprintf(stderr, "FAIL %s file is not a regular file\n", label);
        fflush(stderr);
        _exit(0);
    }

    return fd;
}

class BuiltinCheckerWorker : public Napi::AsyncWorker {
private:
    std::string outputFile, answerFile;
    std::function<void ()> checkerFunction;

    std::string message;

public:
    BuiltinCheckerWorker(
        Napi::Function &&callback,
        std::string &&outputFile,
        std::string &&answerFile,
        std::function<void ()> checkerFunction
    ) : Napi::AsyncWorker(callback), outputFile(outputFile), answerFile(answerFile), checkerFunction(checkerFunction) {}

    void Execute() {
        pid_t pid = 0;
        int readPipeFd = -1;
        try {
            int pipeFd[2];
            if (pipe(pipeFd) != 0) {
                throw std::system_error(errno, std::system_category(), "pipe");
            }

            pid = fork();
            if (pid == -1) {
                // Failed
                close(pipeFd[0]);
                close(pipeFd[1]);
                throw std::system_error(errno, std::system_category(), "fork");
            } else if (pid == 0) {
                // Child
                atexit(preventNodejsCleanup);

                int nullFd = open("/dev/null", O_RDWR);
                if (nullFd >= 0) {
                    dup2(nullFd, STDIN_FILENO);
                    dup2(nullFd, STDOUT_FILENO);
                    if (nullFd > STDERR_FILENO) {
                        close(nullFd);
                    }
                } else {
                    close(STDIN_FILENO);
                    close(STDOUT_FILENO);
                }

                setpgid(0, 0);

                if (pipeFd[1] != STDERR_FILENO) {
                    dup2(pipeFd[1], STDERR_FILENO);
                    close(pipeFd[1]);
                }
                close(pipeFd[0]);

                // Verify regular files without following symlinks or blocking on FIFOs.
                int outputFd = openVerifiedRegularFile(outputFile, "output");
                int answerFd = openVerifiedRegularFile(answerFile, "answer");
#ifdef __linux__
                std::string checkedOutputPath = "/proc/self/fd/" + std::to_string(outputFd);
                std::string checkedAnswerPath = "/proc/self/fd/" + std::to_string(answerFd);
#else
                close(outputFd);
                close(answerFd);
                std::string checkedOutputPath = outputFile;
                std::string checkedAnswerPath = answerFile;
#endif

                // registerTestlib(3, ...) omitted argv[0], but registerTestlibCmd requires it.
                char programName[] = "";
                char inputFile[] = "/dev/null";
                char *checkerArgv[] = {programName, inputFile, checkedOutputPath.data(), checkedAnswerPath.data()};
                registerTestlibCmd(4, checkerArgv);
                checkerFunction();
                quitf(_fail, "Builtin checker returned without reporting a result");
            }

            // Parent
            close(pipeFd[1]);
            readPipeFd = pipeFd[0];

            const size_t BUFFER_SIZE = 64 * 1024;
            char buffer[BUFFER_SIZE];

            ssize_t size;
            while ((size = read(readPipeFd, buffer, BUFFER_SIZE)) > 0) {
                message.append(buffer, size);
            }

            if (size == -1) {
                throw std::system_error(errno, std::system_category(), "read");
            }
        }
        catch (std::exception &ex) {
            SetError(ex.what());
        }
        catch (...) {
            SetError("Unknown error");
        }

        if (readPipeFd >= 0) {
            close(readPipeFd);
        }
        if (pid > 0) {
            kill(pid, SIGKILL);
            waitpid(pid, NULL, 0);
        }
    }

    void OnOK() {
        auto env = Env();
        Callback().Call({env.Undefined(), Napi::String::New(env, message)});
    }
};

void runBuiltinChecker(const Napi::CallbackInfo &info, std::function<void ()> checkerFunction) {
    auto worker = new BuiltinCheckerWorker(
        info[3].As<Napi::Function>(),
        info[0].As<Napi::String>().Utf8Value(),
        info[1].As<Napi::String>().Utf8Value(),
        checkerFunction
    );
    worker->Queue();
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    // testlib is registered only in forked checker workers, while its default
    // finalizer also runs in the Node host process and would force exit code 3.
    disableFinalizeGuard();

    exports.Set("runBuiltinChecker", Napi::Function::New(env, [] (const Napi::CallbackInfo &info) {
        const auto config = info[2].As<Napi::Object>();
        auto type = config.Get("type").As<Napi::String>().Utf8Value();
        if (type == "integers")
            runBuiltinChecker(info, builtinCheckerIntegers);
        else if (type == "floats") {
            const int precision = config.Get("precision").As<Napi::Number>().Int32Value();
            runBuiltinChecker(info, std::bind(builtinCheckerFloats, precision));
        } else if (type == "lines") {
            const bool caseSensitive = config.Get("caseSensitive").As<Napi::Boolean>().Value();
            runBuiltinChecker(info, std::bind(builtinCheckerLines, caseSensitive));
        } else
            runBuiltinChecker(info, builtinCheckerBinary);
    }));
    return exports;
}

NODE_API_MODULE(NODE_MODULE_NAME, Init)
