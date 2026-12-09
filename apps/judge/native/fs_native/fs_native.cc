#include <napi.h>
#include <cerrno>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <filesystem>
#include <functional>
#include <grp.h>
#include <pwd.h>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
#include <vector>

using ReturnValueMaker = std::function<Napi::Value (Napi::Env env)>;
using OperationExecuter = std::function<ReturnValueMaker ()>;
using OperationHandler = std::function<OperationExecuter (const Napi::CallbackInfo &info)>;

class AsyncFileSystemOperationWorker : public Napi::AsyncWorker {
private:
    OperationExecuter operationExecuter;
    ReturnValueMaker returnValueMaker;
    Napi::Promise::Deferred deferred;

public:
    AsyncFileSystemOperationWorker(
        Napi::Env env,
        OperationExecuter operationExecuter
    ) : Napi::AsyncWorker(env), operationExecuter(operationExecuter), deferred(Napi::Promise::Deferred::New(env)) {}

    Napi::Promise getPromise() const {
        return deferred.Promise();
    }

    void Execute() {
        try {
            returnValueMaker = operationExecuter();
        } catch (std::exception &ex) {
            SetError(ex.what());
        }
    }

    void OnOK() {
        Napi::Value returnValue;
        try {
            returnValue = returnValueMaker(Env());
        } catch (std::exception &ex) {
            SetError(ex.what());
            deferred.Reject(Napi::Error::New(Env(), ex.what()).Value());
            return;
        }

        deferred.Resolve(returnValue);
    }

    void OnError(const Napi::Error &error) {
        deferred.Reject(error.Value());
    }
};

namespace {

class ScopedFd {
private:
    int fd;

public:
    explicit ScopedFd(int fd = -1) : fd(fd) {}
    ScopedFd(const ScopedFd &) = delete;
    ScopedFd &operator=(const ScopedFd &) = delete;
    ScopedFd(ScopedFd &&other) noexcept : fd(other.fd) {
        other.fd = -1;
    }
    ScopedFd &operator=(ScopedFd &&other) noexcept {
        if (this != &other) {
            reset();
            fd = other.fd;
            other.fd = -1;
        }
        return *this;
    }
    ~ScopedFd() {
        reset();
    }

    int get() const {
        return fd;
    }

    int release() {
        int current = fd;
        fd = -1;
        return current;
    }

    void reset(int newFd = -1) {
        if (fd >= 0) {
            close(fd);
        }
        fd = newFd;
    }
};

class ScopedDir {
private:
    DIR *dir;

public:
    explicit ScopedDir(DIR *dir = nullptr) : dir(dir) {}
    ScopedDir(const ScopedDir &) = delete;
    ScopedDir &operator=(const ScopedDir &) = delete;
    ~ScopedDir() {
        if (dir != nullptr) {
            closedir(dir);
        }
    }

    DIR *get() const {
        return dir;
    }
};

[[noreturn]] void throwFsError(const std::string &operation, int err) {
    throw std::filesystem::filesystem_error(
        operation,
        std::error_code(err, std::system_category())
    );
}

std::string joinChildPath(const std::string &parent, const char *name) {
    if (parent.empty() || parent.back() == '/') {
        return parent + name;
    }
    return parent + "/" + name;
}

bool isDotEntry(const char *name) {
    return std::strcmp(name, ".") == 0 || std::strcmp(name, "..") == 0;
}

std::string readLinkAtPath(int dirFd, const char *name, const std::string &fullPath) {
    std::vector<char> buffer(4096);
    while (true) {
        ssize_t length = readlinkat(dirFd, name, buffer.data(), buffer.size());
        if (length < 0) {
            throwFsError("readlinkat(" + fullPath + ")", errno);
        }
        if (static_cast<size_t>(length) < buffer.size()) {
            return std::string(buffer.data(), static_cast<size_t>(length));
        }
        buffer.resize(buffer.size() * 2);
    }
}

void copyRegularFileFd(
    int srcFd,
    const std::string &srcPath,
    int dstDirFd,
    const char *dstName,
    const std::string &dstPath,
    mode_t mode
) {
    struct stat srcStat;
    if (fstat(srcFd, &srcStat) != 0) {
        throwFsError("fstat(" + srcPath + ")", errno);
    }
    if (!S_ISREG(srcStat.st_mode)) {
        throwFsError("copy(" + srcPath + ")", EOPNOTSUPP);
    }

    // Remove any existing destination entry (including symlinks) before creating
    // the new regular file with O_CREAT | O_EXCL | O_NOFOLLOW so we never follow
    // a symlink at the destination path.
    if (unlinkat(dstDirFd, dstName, 0) != 0 && errno != ENOENT) {
        throwFsError("unlinkat(" + dstPath + ")", errno);
    }

    ScopedFd dstFd(openat(
        dstDirFd,
        dstName,
        O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
        mode & 0777
    ));
    if (dstFd.get() < 0) {
        throwFsError("openat(" + dstPath + ")", errno);
    }

#ifdef __linux__
    constexpr size_t MAX_COPY_CHUNK = 0x40000000;
    while (true) {
        ssize_t copied = copy_file_range(srcFd, nullptr, dstFd.get(), nullptr, MAX_COPY_CHUNK, 0);
        if (copied == 0) {
            return;
        }
        if (copied < 0) {
            if (errno == EINTR) continue;
            if (errno == EXDEV || errno == ENOSYS || errno == EOPNOTSUPP || errno == EINVAL) {
                break;
            }
            throwFsError("copy_file_range(" + srcPath + " -> " + dstPath + ")", errno);
        }
    }
#endif

    constexpr size_t BUFFER_SIZE = 64 * 1024;
    std::vector<char> buffer(BUFFER_SIZE);
    while (true) {
        ssize_t bytesRead = read(srcFd, buffer.data(), buffer.size());
        if (bytesRead < 0) {
            if (errno == EINTR) continue;
            throwFsError("read(" + srcPath + ")", errno);
        }
        if (bytesRead == 0) break;

        size_t offset = 0;
        while (offset < static_cast<size_t>(bytesRead)) {
            ssize_t bytesWritten = write(dstFd.get(), buffer.data() + offset, static_cast<size_t>(bytesRead) - offset);
            if (bytesWritten < 0) {
                if (errno == EINTR) continue;
                throwFsError("write(" + dstPath + ")", errno);
            }
            offset += static_cast<size_t>(bytesWritten);
        }
    }
}

void copyDirectoryFd(
    ScopedFd srcDirFd,
    const std::string &srcPath,
    int dstDirFd,
    const std::string &dstPath
) {
    int rawSrcFd = srcDirFd.get();
    ScopedDir dir(fdopendir(srcDirFd.release()));
    if (dir.get() == nullptr) {
        close(rawSrcFd);
        throwFsError("fdopendir(" + srcPath + ")", errno);
    }

    while (true) {
        errno = 0;
        struct dirent *entry = readdir(dir.get());
        if (entry == nullptr) {
            if (errno != 0) {
                throwFsError("readdir(" + srcPath + ")", errno);
            }
            break;
        }
        if (isDotEntry(entry->d_name)) continue;

        std::string entrySrcPath = joinChildPath(srcPath, entry->d_name);
        std::string entryDstPath = joinChildPath(dstPath, entry->d_name);

        struct stat entryStat;
        if (fstatat(dirfd(dir.get()), entry->d_name, &entryStat, AT_SYMLINK_NOFOLLOW) != 0) {
            throwFsError("fstatat(" + entrySrcPath + ")", errno);
        }

        if (S_ISDIR(entryStat.st_mode)) {
            if (mkdirat(dstDirFd, entry->d_name, entryStat.st_mode & 0777) != 0 && errno != EEXIST) {
                throwFsError("mkdirat(" + entryDstPath + ")", errno);
            }
            ScopedFd childSrcFd(openat(dirfd(dir.get()), entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (childSrcFd.get() < 0) {
                throwFsError("openat(" + entrySrcPath + ")", errno);
            }
            ScopedFd childDstFd(openat(dstDirFd, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (childDstFd.get() < 0) {
                throwFsError("openat(" + entryDstPath + ")", errno);
            }
            copyDirectoryFd(std::move(childSrcFd), entrySrcPath, childDstFd.get(), entryDstPath);
        } else if (S_ISREG(entryStat.st_mode)) {
            ScopedFd childSrcFd(openat(dirfd(dir.get()), entry->d_name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));
            if (childSrcFd.get() < 0) {
                throwFsError("openat(" + entrySrcPath + ")", errno);
            }
            copyRegularFileFd(childSrcFd.get(), entrySrcPath, dstDirFd, entry->d_name, entryDstPath, entryStat.st_mode);
        } else if (S_ISLNK(entryStat.st_mode)) {
            std::string target = readLinkAtPath(dirfd(dir.get()), entry->d_name, entrySrcPath);
            if (unlinkat(dstDirFd, entry->d_name, 0) != 0 && errno != ENOENT) {
                throwFsError("unlinkat(" + entryDstPath + ")", errno);
            }
            if (symlinkat(target.c_str(), dstDirFd, entry->d_name) != 0) {
                throwFsError("symlinkat(" + entryDstPath + ")", errno);
            }
        } else {
            throwFsError("copy(" + entrySrcPath + ")", EOPNOTSUPP);
        }
    }
}

void copyPathNoFollow(const std::string &src, const std::string &dst) {
    struct stat srcStat;
    if (lstat(src.c_str(), &srcStat) != 0) {
        throwFsError("lstat(" + src + ")", errno);
    }

    if (S_ISREG(srcStat.st_mode)) {
        ScopedFd srcFd(open(src.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));
        if (srcFd.get() < 0) {
            throwFsError("open(" + src + ")", errno);
        }
        copyRegularFileFd(srcFd.get(), src, AT_FDCWD, dst.c_str(), dst, srcStat.st_mode);
    } else if (S_ISDIR(srcStat.st_mode)) {
        if (mkdir(dst.c_str(), srcStat.st_mode & 0777) != 0 && errno != EEXIST) {
            throwFsError("mkdir(" + dst + ")", errno);
        }
        ScopedFd srcDirFd(open(src.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (srcDirFd.get() < 0) {
            throwFsError("open(" + src + ")", errno);
        }
        ScopedFd dstDirFd(open(dst.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (dstDirFd.get() < 0) {
            throwFsError("open(" + dst + ")", errno);
        }
        copyDirectoryFd(std::move(srcDirFd), src, dstDirFd.get(), dst);
    } else if (S_ISLNK(srcStat.st_mode)) {
        std::string target = readLinkAtPath(AT_FDCWD, src.c_str(), src);
        if (unlink(dst.c_str()) != 0 && errno != ENOENT) {
            throwFsError("unlink(" + dst + ")", errno);
        }
        if (symlink(target.c_str(), dst.c_str()) != 0) {
            throwFsError("symlink(" + dst + ")", errno);
        }
    } else {
        throwFsError("copy(" + src + ")", EOPNOTSUPP);
    }
}

uintmax_t calcDirSizeNoFollow(ScopedFd dirFd, const std::string &dirPath) {
    int rawFd = dirFd.get();
    ScopedDir dir(fdopendir(dirFd.release()));
    if (dir.get() == nullptr) {
        close(rawFd);
        throwFsError("fdopendir(" + dirPath + ")", errno);
    }

    uintmax_t total = 0;
    while (true) {
        errno = 0;
        struct dirent *entry = readdir(dir.get());
        if (entry == nullptr) {
            if (errno != 0) {
                throwFsError("readdir(" + dirPath + ")", errno);
            }
            break;
        }
        if (isDotEntry(entry->d_name)) continue;

        std::string entryPath = joinChildPath(dirPath, entry->d_name);
        struct stat entryStat;
        if (fstatat(dirfd(dir.get()), entry->d_name, &entryStat, AT_SYMLINK_NOFOLLOW) != 0) {
            throwFsError("fstatat(" + entryPath + ")", errno);
        }

        total += static_cast<uintmax_t>(entryStat.st_size);
        if (S_ISDIR(entryStat.st_mode)) {
            ScopedFd childFd(openat(dirfd(dir.get()), entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (childFd.get() < 0) {
                throwFsError("openat(" + entryPath + ")", errno);
            }
            total += calcDirSizeNoFollow(std::move(childFd), entryPath);
        }
    }
    return total;
}

void applyChmodownToFd(
    int fd,
    const std::string &entryPath,
    bool changeMode,
    mode_t mode,
    bool changeOwner,
    uid_t owner,
    bool changeGroup,
    gid_t group
) {
    if (changeOwner || changeGroup) {
        if (fchown(fd, owner, group) != 0) {
            throwFsError("fchown(" + entryPath + ")", errno);
        }
    }
    if (changeMode) {
        if (fchmod(fd, mode) != 0) {
            throwFsError("fchmod(" + entryPath + ")", errno);
        }
    }
}

void chmodownDirNoFollow(
    ScopedFd dirFd,
    const std::string &dirPath,
    bool changeMode,
    mode_t mode,
    bool changeOwner,
    uid_t owner,
    bool changeGroup,
    gid_t group
) {
    applyChmodownToFd(dirFd.get(), dirPath, changeMode, mode, changeOwner, owner, changeGroup, group);

    int rawFd = dirFd.get();
    ScopedDir dir(fdopendir(dirFd.release()));
    if (dir.get() == nullptr) {
        close(rawFd);
        throwFsError("fdopendir(" + dirPath + ")", errno);
    }

    while (true) {
        errno = 0;
        struct dirent *entry = readdir(dir.get());
        if (entry == nullptr) {
            if (errno != 0) {
                throwFsError("readdir(" + dirPath + ")", errno);
            }
            break;
        }
        if (isDotEntry(entry->d_name)) continue;

        std::string entryPath = joinChildPath(dirPath, entry->d_name);
        struct stat entryStat;
        if (fstatat(dirfd(dir.get()), entry->d_name, &entryStat, AT_SYMLINK_NOFOLLOW) != 0) {
            throwFsError("fstatat(" + entryPath + ")", errno);
        }

        if (S_ISDIR(entryStat.st_mode)) {
            ScopedFd childFd(openat(dirfd(dir.get()), entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
            if (childFd.get() < 0) {
                throwFsError("openat(" + entryPath + ")", errno);
            }
            chmodownDirNoFollow(std::move(childFd), entryPath, changeMode, mode, changeOwner, owner, changeGroup, group);
        } else if (S_ISREG(entryStat.st_mode)) {
            ScopedFd childFd(openat(dirfd(dir.get()), entry->d_name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));
            if (childFd.get() < 0) {
                throwFsError("openat(" + entryPath + ")", errno);
            }
            struct stat fdStat;
            if (fstat(childFd.get(), &fdStat) != 0) {
                throwFsError("fstat(" + entryPath + ")", errno);
            }
            if (!S_ISREG(fdStat.st_mode)) {
                continue;
            }
            applyChmodownToFd(childFd.get(), entryPath, changeMode, mode, changeOwner, owner, changeGroup, group);
        } else {
            // Never follow symlinks or open FIFOs/sockets/devices while adjusting permissions.
            if (changeOwner || changeGroup) {
                if (fchownat(dirfd(dir.get()), entry->d_name, owner, group, AT_SYMLINK_NOFOLLOW) != 0) {
                    throwFsError("fchownat(" + entryPath + ")", errno);
                }
            }
        }
    }
}

} // namespace

auto Init(Napi::Env env, Napi::Object exports) {
    auto defineOperation = [&] (const std::string &name, OperationHandler handler) {
        // Async version
        exports.Set(name, Napi::Function::New(env, [=] (const Napi::CallbackInfo &info) -> Napi::Value {
            OperationExecuter executer;
            try {
                executer = handler(info);
            } catch (std::exception &ex) {
                Napi::Error::New(info.Env(), ex.what()).ThrowAsJavaScriptException();
                return info.Env().Undefined();
            }

            auto worker = new AsyncFileSystemOperationWorker(info.Env(), executer);
            worker->Queue();

            return worker->getPromise();
        }));

        // Sync version
        exports.Set(name + "Sync", Napi::Function::New(env, [=] (const Napi::CallbackInfo &info) {
            try {
                OperationExecuter executer = handler(info);
                ReturnValueMaker returnValueMaker = executer();
                return returnValueMaker(info.Env());
            } catch (std::exception &ex) {
                Napi::Error::New(info.Env(), ex.what()).ThrowAsJavaScriptException();
                return info.Env().Undefined();
            }
        }));
    };

    defineOperation("remove", [] (const Napi::CallbackInfo &info) {
        std::string path = info[0].As<Napi::String>().Utf8Value();

        return [=] () {
            std::filesystem::remove_all(path);

            return [=] (Napi::Env env) {
                return env.Undefined();
            };
        };
    });

    defineOperation("copy", [] (const Napi::CallbackInfo &info) {
        std::string src = info[0].As<Napi::String>().Utf8Value(),
                    dst = info[1].As<Napi::String>().Utf8Value();

        return [=] () {
            copyPathNoFollow(src, dst);

            return [=] (Napi::Env env) {
                return env.Undefined();
            };
        };
    });

    defineOperation("exists", [] (const Napi::CallbackInfo &info) {
        std::string path = info[0].As<Napi::String>().Utf8Value();

        return [=] () {
            bool result = std::filesystem::exists(path);

            return [=] (Napi::Env env) {
                return Napi::Boolean::New(env, result);
            };
        };
    });

    defineOperation("ensureDir", [] (const Napi::CallbackInfo &info) {
        std::string path = info[0].As<Napi::String>().Utf8Value();

        return [=] () {
            std::filesystem::create_directories(path);

            return [=] (Napi::Env env) {
                return env.Undefined();
            };
        };
    });

    defineOperation("emptyDir", [] (const Napi::CallbackInfo &info) {
        std::string path = info[0].As<Napi::String>().Utf8Value();

        return [=] () {
            struct stat st;
            if (lstat(path.c_str(), &st) != 0) {
                throwFsError("lstat(" + path + ")", errno);
            }
            if (S_ISLNK(st.st_mode)) {
                throwFsError("emptyDir(" + path + ")", ELOOP);
            }
            if (!S_ISDIR(st.st_mode)) {
                throwFsError("emptyDir(" + path + ")", ENOTDIR);
            }

            for (const auto &entry : std::filesystem::directory_iterator(path))
                std::filesystem::remove_all(entry.path());

            return [=] (Napi::Env env) {
                return env.Undefined();
            };
        };
    });

    // std::filesystem doesn't support file_size() on directories well, so use POSIX APIs instead.
    defineOperation("calcSize", [] (const Napi::CallbackInfo &info) {
        std::string path = info[0].As<Napi::String>().Utf8Value();

        return [=] () {
            struct stat st;
            if (lstat(path.c_str(), &st) != 0) {
                throwFsError("lstat(" + path + ")", errno);
            }

            uintmax_t result = static_cast<uintmax_t>(st.st_size);
            if (S_ISDIR(st.st_mode)) {
                ScopedFd dirFd(open(path.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
                if (dirFd.get() < 0) {
                    throwFsError("open(" + path + ")", errno);
                }
                result += calcDirSizeNoFollow(std::move(dirFd), path);
            }

            return [=] (Napi::Env env) {
                return Napi::Number::From(env, result);
            };
        };
    });

    defineOperation("chmodown", [] (const Napi::CallbackInfo &info) {
        std::string path = info[0].As<Napi::String>().Utf8Value();
        auto parameters = info[1].As<Napi::Object>();

        auto parameterMode = parameters.Get("mode"),
             parameterOwner = parameters.Get("owner"),
             parameterGroup = parameters.Get("group");
        bool changeMode = !(parameterMode.IsNull() || parameterMode.IsUndefined()),
             changeOwner = !(parameterOwner.IsNull() || parameterOwner.IsUndefined()),
             changeGroup = !(parameterGroup.IsNull() || parameterGroup.IsUndefined());

        mode_t mode = 0;
        uid_t owner = -1;
        gid_t group = -1;

        if (changeMode) {
            mode = parameterMode.As<Napi::Number>().Int64Value();
        }

        struct passwd pwd, *pwdResult = nullptr;
        long pwBufferSize = sysconf(_SC_GETPW_R_SIZE_MAX);
        if (pwBufferSize == -1) {
            pwBufferSize = 16384;
        }
        std::vector<char> pwBuffer(static_cast<size_t>(pwBufferSize));

        if (changeOwner) {
            if (parameterOwner.IsNumber()) {
                owner = parameterOwner.As<Napi::Number>().Int64Value();
            } else if (parameterOwner.IsString()) {
                std::string name = parameterOwner.As<Napi::String>().Utf8Value();
                if (getpwnam_r(name.c_str(), &pwd, pwBuffer.data(), pwBuffer.size(), &pwdResult) == 0) {
                    if (!pwdResult)
                        throw std::invalid_argument("No such user by name: " + name);
                } else {
                    throwFsError("getpwnam_r(" + name + ")", errno);
                }

                owner = pwd.pw_uid;
            } else {
                throw std::invalid_argument("Invalid type of parameter owner");
            }
        }

        if (changeGroup) {
            if (parameterGroup.IsNumber()) {
                group = parameterGroup.As<Napi::Number>().Int64Value();
            } else if (parameterGroup.IsString()) {
                std::string name = parameterGroup.As<Napi::String>().Utf8Value();

                struct group grp, *grpResult = nullptr;
                long grBufferSize = sysconf(_SC_GETGR_R_SIZE_MAX);
                if (grBufferSize == -1) {
                    grBufferSize = 16384;
                }
                std::vector<char> grBuffer(static_cast<size_t>(grBufferSize));

                if (getgrnam_r(name.c_str(), &grp, grBuffer.data(), grBuffer.size(), &grpResult) == 0) {
                    if (!grpResult)
                        throw std::invalid_argument("No such group by name: " + name);
                } else {
                    throwFsError("getgrnam_r(" + name + ")", errno);
                }

                group = grp.gr_gid;
            } else if (parameterGroup.IsBoolean()) {
                if (parameterGroup.As<Napi::Boolean>().Value()) {
                    // Use the group of user
                    if (!changeOwner)
                        throw std::invalid_argument("The owner is not specfied.");

                    if (!pwdResult) {
                        if (getpwuid_r(owner, &pwd, pwBuffer.data(), pwBuffer.size(), &pwdResult) == 0) {
                            if (!pwdResult)
                                throw std::invalid_argument("No such user by uid: " + std::to_string(owner));
                        } else {
                            throwFsError("getpwuid_r(" + std::to_string(owner) + ")", errno);
                        }
                    }

                    group = pwd.pw_gid;
                } else
                    changeGroup = false;
            } else {
                throw std::invalid_argument("Invalid type of parameter group");
            }
        }

        return [=] () {
            struct stat st;
            if (lstat(path.c_str(), &st) != 0) {
                throwFsError("lstat(" + path + ")", errno);
            }
            if (S_ISLNK(st.st_mode)) {
                throwFsError("chmodown(" + path + ")", ELOOP);
            }
            if (S_ISDIR(st.st_mode)) {
                ScopedFd dirFd(open(path.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
                if (dirFd.get() < 0) {
                    throwFsError("open(" + path + ")", errno);
                }
                chmodownDirNoFollow(std::move(dirFd), path, changeMode, mode, changeOwner, owner, changeGroup, group);
            } else if (S_ISREG(st.st_mode)) {
                ScopedFd fileFd(open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC));
                if (fileFd.get() < 0) {
                    throwFsError("open(" + path + ")", errno);
                }
                struct stat fdStat;
                if (fstat(fileFd.get(), &fdStat) != 0) {
                    throwFsError("fstat(" + path + ")", errno);
                }
                if (!S_ISREG(fdStat.st_mode)) {
                    throwFsError("chmodown(" + path + ")", EOPNOTSUPP);
                }
                applyChmodownToFd(fileFd.get(), path, changeMode, mode, changeOwner, owner, changeGroup, group);
            } else if (changeOwner || changeGroup) {
                if (lchown(path.c_str(), owner, group) != 0) {
                    throwFsError("lchown(" + path + ")", errno);
                }
            }

            return [=] (Napi::Env env) {
                return env.Undefined();
            };
        };
    });

    return exports;
}

NODE_API_MODULE(NODE_MODULE_NAME, Init)
