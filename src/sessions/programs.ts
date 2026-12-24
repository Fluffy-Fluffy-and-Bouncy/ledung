// The programs that run what they are given, for the checks that read a command (sensitive.ts, secret-file.ts).

/** Shells: a heredoc they read is commands, and so is a quoted argument after RUN_OPTION. */
export const SHELL = /^(?:.*[\\/])?(?:bash|sh|zsh|dash|ksh|fish|pwsh|powershell|cmd|ssh)(?:\.exe)?$/i;
/** Interpreters: what they read is code, which runs a command only through a call that starts a program. */
export const SCRIPT = /^(?:.*[\\/])?(?:python[\d.]*|py|node|bun|deno|perl|ruby)(?:\.exe)?$/i;
/**
 * Calls by which a script starts a program (or runs code it builds). A script without any of them, as most
 * note and file edits are, names commands only in its strings and can't run one, so its text is only text
 * (2026-10-13 22:47: a python edit of lead notes that mentioned gh pr merge was asked). With one, the whole
 * script is matched.
 */
export const STARTS_PROGRAMS = /\b(?:subprocess|os\.(?:system|popen|exec\w*|spawn\w*|posix_spawn\w*)|pty\.spawn|Popen|child_process|exec(?:File)?Sync|spawn(?:Sync)?\s*\(|exec(?:File)?\s*\(|Bun\.(?:spawn|\$)|Deno\.(?:run|Command)|system\s*\(|IPC::|open3|shell_exec|ctypes|__import__|importlib|eval\s*\()|\bqx\s*[({/]|%x[({]/;
/** Options after which a quoted argument is run, not read: `bash -c`, `pwsh -Command`, `cmd /c`, `python -c`, `node -e`. */
export const RUN_OPTION = /^(?:-[a-z]*c|-command|--command|\/c|-e|--eval)$/i;
/** Programs whose quoted arguments are commands: `ssh host "…"`, `eval "…"`, `watch "…"`, `xargs sh -c '…'`. */
export const RUNS_ARGUMENTS = /^(?:.*[\\/])?(?:ssh|eval|watch|xargs)(?:\.exe)?$/i;
