// Tiny launcher linked as runtime bin/opencode for Termux-style OpenCode (bun + lib/opencode).
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv, char **envp) {
  const char *prefix = getenv("PREFIX");
  if (!prefix) {
    fprintf(stderr, "PREFIX is not set\n");
    return 127;
  }
  char bun[PATH_MAX], index[PATH_MAX], config[PATH_MAX], ptydir[PATH_MAX];
  snprintf(bun, sizeof bun, "%s/bin/bun", prefix);
  snprintf(index, sizeof index, "%s/opencode-termux/index.js", prefix);
  // Bun ignores the script and exits 0 when the path is a separate argument.
  snprintf(config, sizeof config, "--config=%s/opencode-termux/bunfig.toml", prefix);
  if (access(bun, X_OK) != 0 || access(index, R_OK) != 0) {
    fprintf(stderr, "OpenCode bundle missing under %s\n", prefix);
    return 127;
  }
  setenv("OPENCODE_DISABLE_AUTOUPDATE", "1", 1);
  const char *tmp = getenv("TMPDIR");
  if (!tmp) tmp = getenv("HOME");
  if (!tmp) tmp = prefix;
  snprintf(ptydir, sizeof ptydir, "%s", tmp);
  setenv("OPENCODE_PTY_SOCKET_DIR", ptydir, 0);
  char *args[72];
  int i = 0;
  args[i++] = bun;
  args[i++] = "--smol";
  args[i++] = "--no-install";
  args[i++] = "--no-env-file";
  args[i++] = "--no-warnings";
  args[i++] = config;
  args[i++] = index;
  for (int a = 1; a < argc && i < 70; a++) args[i++] = argv[a];
  args[i] = NULL;
  execve(bun, args, envp);
  perror("execve");
  return 127;
}