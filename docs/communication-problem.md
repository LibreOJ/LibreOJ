# 通信题（Communication）评测与出题规范

LibreOJ 内置的 `Communication` 题型支持：
- **单文件多阶段**（例如同一份代码分两轮运行，由 Manager 通过 `stdin` 告知角色，每轮独立沙箱销毁以防止静态变量作弊）；
- **多文件多角色**（例如提交 `Alice` 和 `Bob` 两份完整程序，共用同一种编程语言和编译选项，各自可配置独立的头文件）；
- **串行（`sequential`）与并发（`parallel`）两种调度模式**；
- **标准 I/O + Testlib 兼容**：所有用户进程均使用标准输入输出（`stdin`/`stdout`）；Manager 的标准输入输出（fd `0`/`1`）直接连接第 0 号进程，并兼容 `testlib.h` 的 `registerInteraction`。

---

## 一、`judgeInfo` 配置说明

```yaml
fullScore: 100
timeLimit: 2000           # 用户侧时间限制 (ms)
memoryLimit: 512          # 单个用户进程内存限制 (MiB)
runSamples: false

targets:                  # 1~8 个提交角色
  - id: alice             # 角色 ID，仅允许 [a-zA-Z0-9_-]{1,32}
    name: Alice           # 前端标签页显示名（可选）
    extraSourceFiles:     # 可选，按语言提供附加文件
      cpp:
        alice.h: alice.h
  - id: bob
    name: Bob
    extraSourceFiles:
      cpp:
        bob.h: bob.h

communication:
  mode: sequential        # sequential（串行多阶段）| parallel（并发多进程）
  timeAccounting: sum     # sum（累加各用户进程 CPU，默认）| max（取单进程最大 CPU）
  processes:              # 1~8 个要运行的进程实例（按 0..K-1 编号）
    - target: alice
    - target: bob

manager:
  language: cpp
  compileAndRunOptions:
    compiler: g++
    std: c++20
    O: "2"
    m: "64"
  filename: manager.cpp
  timeLimit: 5000         # 可选，默认与用户侧一致
  memoryLimit: 512        # 可选

subtasks:
  - scoringType: Sum
    points: 100
    testcases:
      - inputFile: 1.in
        outputFile: 1.out # 可选：若提供则作为 argv[3] / COMM_ANSWER_FILE 传给 Manager
```

---

## 二、Manager（调度与裁判）接口规范

Manager 运行在独立的 cgroup v2 沙箱中，所有用户进程运行在各自完全隔离的沙箱与独立工作目录中，彼此无法访问对方的文件或测试数据。

### 1. 命令行参数（兼容 Testlib `registerInteraction`）
- `argv[1]`：测试点输入文件路径（只读）
- `argv[2]`：`/dev/null`（日志占位）
- `argv[3]`：可选，仅当测试点配置了 `outputFile` 时传入标准答案文件路径

### 2. 环境变量与管道文件描述符
Judge 在启动 Manager 前会为 `processes` 中的每个进程 `i`（`0 <= i < K`）创建一对单向内核管道：
- **写向进程 `i` 的 stdin**（`TO_USER_FD_i`）
- **读取进程 `i` 的 stdout**（`FROM_USER_FD_i`）

| 环境变量 | 含义 | 示例 |
| --- | --- | --- |
| `COMM_MODE` | 运行模式 | `sequential` 或 `parallel` |
| `COMM_TIME_ACCOUNTING` | 时间统计方式 | `sum` 或 `max` |
| `COMM_PROCESS_COUNT` | 进程实例总数 $K$ | `2` |
| `COMM_INPUT_FILE` | 测试点输入文件路径 | `/sandbox/working/...` |
| `COMM_ANSWER_FILE` | 可选，标准答案文件路径 | `/sandbox/working/...` |
| `COMM_TO_USER_FD_0` | 写向进程 0 的 fd（**固定为 `1`，即 `stdout`**） | `1` |
| `COMM_FROM_USER_FD_0` | 读取进程 0 的 fd（**固定为 `0`，即 `stdin`**） | `0` |
| `COMM_TO_USER_FD_<i>` | 写向进程 `i`（`i >= 1`）的继承 fd | `7` |
| `COMM_FROM_USER_FD_<i>` | 读取进程 `i`（`i >= 1`）的继承 fd | `6` |
| `COMM_TO_USER_FDS` | 逗号分隔的全部写端 fd 列表 | `1,7` |
| `COMM_FROM_USER_FDS` | 逗号分隔的全部读端 fd 列表 | `0,6` |

> **标准 I/O 兼容性**：第 0 号进程直接接在 Manager 的 `stdin`（`0`）与 `stdout`（`1`）上。因此：
> - 当只有 1 个进程时，Manager 可以直接用标准 `testlib.h` 的 `registerInteraction` 读写 `cin/cout`；
> - 当有 2 个进程（如 Alice + Bob）时，第 0 号进程（Alice）既可直接用 `stdout`/`stdin`，也可以和第 1 号进程（Bob）一样统一按 `COMM_TO_USER_FD_i` / `COMM_FROM_USER_FD_i` 读写。

### 3. 判分输出（Testlib 格式）
Manager 通过 `stderr` 输出标准 Testlib 结果：
- 满分：`ok ...`（对应得分率 `100`）
- 部分分：`points <0..100> ...` 或 `partially correct (<0..200>) ...`
- 答案错误：`wrong answer ...`（对应得分率 `0`）

---

## 三、常见模式 C++ Manager 写法示例

### Alice / Bob 两阶段串行通信（`mode: sequential`）

```cpp
#include "testlib.h"
#include <cstdio>
#include <cstdlib>
#include <string>

int main(int argc, char* argv[]) {
    registerInteraction(argc, argv);
    int n = inf.readInt();

    // 进程 0 (Alice) 连接在标准输入输出 (fd 1 -> Alice stdin, fd 0 <- Alice stdout)
    FILE* to_alice = fdopen(std::atoi(std::getenv("COMM_TO_USER_FD_0")), "w");
    FILE* from_alice = fdopen(std::atoi(std::getenv("COMM_FROM_USER_FD_0")), "r");
    FILE* to_bob = fdopen(std::atoi(std::getenv("COMM_TO_USER_FD_1")), "w");
    FILE* from_bob = fdopen(std::atoi(std::getenv("COMM_FROM_USER_FD_1")), "r");

    // 阶段 1：运行 Alice（发送题目输入 -> 读取编码消息 -> 关闭管道触发 EOF）
    std::fprintf(to_alice, "%d\n", n);
    std::fflush(to_alice);
    std::fclose(to_alice);

    char buf[1024] = {};
    if (std::fscanf(from_alice, "%1023s", buf) != 1) {
        quitf(_wa, "Alice produced no output");
    }
    std::fclose(from_alice);

    // 阶段 2：Alice 退出销毁后，Judge 自动拉起 Bob；发送消息并读取 Bob 答案
    std::fprintf(to_bob, "%s\n", buf);
    std::fflush(to_bob);
    std::fclose(to_bob);

    int ans = -1;
    if (std::fscanf(from_bob, "%d", &ans) != 1) {
        quitf(_wa, "Bob produced no output");
    }
    std::fclose(from_bob);

    if (ans == n) quitf(_ok, "Correct");
    else quitf(_wa, "Expected %d, got %d", n, ans);
}
```

### 附加文件与程序入口
目前暂不支持 Grader 模式。每个角色都需要提交可独立运行的程序。C++ 提交应包含 `main()`，并通过标准输入输出与 Manager 通信。`extraSourceFiles` 只将文件复制到源码目录。选手可以通过 `#include "alice.h"` 引入头文件，编译器不会自动编译或链接附加的 `.cpp` 文件。

## 四、评测机启动

使用 `pnpm --filter @libreoj/judge start` 启动评测机时，启动器会在创建子进程前为每个并发任务预留 9 个等待沙箱退出的线程，并额外保留 4 个 I/O 线程。并发任务数取 `maxConcurrentTasks` 与工作目录数量的较小值。若绕过 `apps/judge/index.mjs` 直接运行 Judge，需要在启动 Node 前自行设置 `UV_THREADPOOL_SIZE`，至少为 `9 × 并发任务数 + 4`。
