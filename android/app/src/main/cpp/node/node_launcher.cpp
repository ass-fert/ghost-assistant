/**
 * 进程内 Node 运行时（libnode）的 JNI 入口。
 *
 * 只做四件事：
 *   1. 把 Java 传来的环境变量写进进程；
 *   2. 把 stdout/stderr 重定向到 logcat（Node 的 console.log 直接写 fd 1，Android 上看不到）；
 *   3. 用 8 MB 栈的线程跑 `node::Start`（V8 默认要的栈比 Android 线程默认的 1 MB 大）；
 *   4. 立刻返回，不阻塞 UI 线程。
 *
 * 不做任何业务判断：服务端入口是 assets 里的 server/android-main.mjs。
 */
#include <android/log.h>
#include <jni.h>
#include <pthread.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

// 只声明 libnode 导出的这一个入口（_ZN4node5StartEiPPc），不 include <node.h>：
// 完整的 V8 头文件树（cppgc/、libplatform/）对 JNI 启动器没有用处，
// 少一层头文件依赖，构建只认 .so 的导出符号。
namespace node {
int Start(int argc, char** argv);
}  // namespace node

#define LOG_TAG "GhostNode"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

constexpr size_t kNodeStackSize = 8 * 1024 * 1024;

std::vector<std::string> g_args;
int g_stdout_pipe = -1;

/** 读管道里的字节，按行转发到 logcat；Node 退出后读到 EOF 自然返回。 */
void* PipeToLogcat(void* arg) {
  const int fd = *static_cast<int*>(arg);
  char buffer[1024];
  std::string line;
  ssize_t read_bytes = 0;
  while ((read_bytes = ::read(fd, buffer, sizeof(buffer))) > 0) {
    for (ssize_t i = 0; i < read_bytes; ++i) {
      if (buffer[i] == '\n') {
        LOGI("%s", line.c_str());
        line.clear();
      } else {
        line.push_back(buffer[i]);
      }
    }
  }
  if (!line.empty()) LOGI("%s", line.c_str());
  ::close(fd);
  return nullptr;
}

void* NodeThread(void* /*arg*/) {
  const int argc = static_cast<int>(g_args.size());
  std::vector<char*> argv;
  argv.reserve(g_args.size() + 1);
  for (std::string& arg : g_args) argv.push_back(const_cast<char*>(arg.c_str()));
  argv.push_back(nullptr);

  // 自检：确认 stdout 已经接上 logcat（Node 的 console.log 走 fd 1）
  const char probe[] = "stdout -> logcat ok\n";
  ::write(STDOUT_FILENO, probe, sizeof(probe) - 1);

  LOGI("node starting: %s", argc > 2 ? g_args[2].c_str() : "(no script)");
  const int code = node::Start(argc, argv.data());
  LOGE("node exited with code %d", code);
  return nullptr;
}

std::string ToString(JNIEnv* env, jstring value) {
  if (value == nullptr) return std::string();
  const char* chars = env->GetStringUTFChars(value, nullptr);
  std::string result(chars == nullptr ? "" : chars);
  if (chars != nullptr) env->ReleaseStringUTFChars(value, chars);
  return result;
}

/** 把管道接到 1/2 号 fd，之后所有 printf / console.log 都进 logcat。 */
void RedirectStdioToLogcat() {
  int fds[2];
  if (::pipe(fds) != 0) {
    LOGE("pipe() failed, stdout will not reach logcat");
    return;
  }
  ::dup2(fds[1], STDOUT_FILENO);
  ::dup2(fds[1], STDERR_FILENO);
  ::close(fds[1]);
  g_stdout_pipe = fds[0];
  // 管道写端已经复制到 1/2，缓冲模式改成行缓冲，避免日志卡在缓冲区里
  ::setvbuf(stdout, nullptr, _IOLBF, 0);
  ::setvbuf(stderr, nullptr, _IONBF, 0);

  static int read_fd;
  read_fd = fds[0];
  pthread_t reader;
  pthread_create(&reader, nullptr, PipeToLogcat, &read_fd);
  pthread_detach(reader);
}

}  // namespace

extern "C" JNIEXPORT jint JNICALL
Java_com_ghost_assistant_NodeRunner_nativeStart(JNIEnv* env, jclass /*clazz*/, jobjectArray argv,
                                               jobjectArray env_pairs) {
  if (argv == nullptr) {
    LOGE("argv is null");
    return -1;
  }

  if (env_pairs != nullptr) {
    const jsize env_count = env->GetArrayLength(env_pairs);
    for (jsize i = 0; i < env_count; ++i) {
      auto item = static_cast<jstring>(env->GetObjectArrayElement(env_pairs, i));
      const std::string pair = ToString(env, item);
      env->DeleteLocalRef(item);
      const size_t equals = pair.find('=');
      if (equals == std::string::npos || equals == 0) continue;
      const std::string key = pair.substr(0, equals);
      const std::string value = pair.substr(equals + 1);
      ::setenv(key.c_str(), value.c_str(), 1);
    }
  }

  const jsize count = env->GetArrayLength(argv);
  g_args.clear();
  g_args.reserve(static_cast<size_t>(count));
  for (jsize i = 0; i < count; ++i) {
    auto item = static_cast<jstring>(env->GetObjectArrayElement(argv, i));
    g_args.push_back(ToString(env, item));
    env->DeleteLocalRef(item);
  }
  if (g_args.empty() || g_args[0].empty()) g_args.insert(g_args.begin(), "node");
  for (size_t i = 0; i < g_args.size(); ++i) {
    LOGI("argv[%zu]=%s", i, g_args[i].c_str());
  }

  RedirectStdioToLogcat();

  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, kNodeStackSize);
  pthread_t thread;
  const int created = pthread_create(&thread, &attr, NodeThread, nullptr);
  pthread_attr_destroy(&attr);
  if (created != 0) {
    LOGE("pthread_create failed: %d", created);
    return -2;
  }
  pthread_detach(thread);
  return 0;
}
