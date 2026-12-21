#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#if !defined(__x86_64__) || defined(__ILP32__)
#error "The DWG sandbox syscall allowlist is qualified for Linux x86-64."
#endif

#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif
#define READ_RUN (LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_EXECUTE)
#define READ_TREE (READ_RUN | LANDLOCK_ACCESS_FS_READ_DIR)
#define WRITE_OUTPUT (LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_TRUNCATE)
#define ALL_FS ((LANDLOCK_ACCESS_FS_TRUNCATE << 1) - 1)
#define INPUT "original.dwg"
#define OUTPUT "derived.dxf"
#define INTERMEDIATE "input.dxf"
#ifndef CONVERTER
#define CONVERTER "/opt/sd-dwg/bin/dwg2dxf"
#endif
#define PYTHON "/usr/local/bin/python3.12"
#define VERIFIER "/opt/sd-dwg/verify-dxf.py"
#define MIB (1024 * 1024)

static void unavailable(void) {
    fputs("DWG sandbox or runtime unavailable\n", stderr);
    exit(125);
}

static void limit(int resource, rlim_t soft, rlim_t hard) {
    const struct rlimit bounds = {soft, hard};
    if (setrlimit(resource, &bounds) < 0)
        unavailable();
}

static void allow_path(int rules, const char *path, unsigned long long access) {
    const int fd = open(path, O_PATH | O_CLOEXEC);
    if (fd < 0)
        unavailable();
    const struct landlock_path_beneath_attr rule = {
        .allowed_access = access, .parent_fd = fd,
    };
    if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &rule, 0) < 0)
        unavailable();
    close(fd);
}

static void restrict_files(int convert, int verify, int normalize) {
    const struct landlock_ruleset_attr ruleset = {.handled_access_fs = ALL_FS};
    if (syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION) < 3)
        unavailable();
    const int rules = (int)syscall(SYS_landlock_create_ruleset, &ruleset, sizeof(ruleset), 0);
    if (rules < 0)
        unavailable();
    allow_path(rules, "/lib/x86_64-linux-gnu", READ_TREE);
    if (!verify)
        allow_path(rules, CONVERTER, READ_RUN);
    if (convert) {
        allow_path(rules, INPUT, LANDLOCK_ACCESS_FS_READ_FILE);
        /* dwg2dxf -y attempts unlink then opens wb. Landlock denies the unlink
           and allows writing only to this preallocated regular inode. */
        allow_path(rules, OUTPUT, WRITE_OUTPUT);
    } else if (verify) {
        allow_path(rules, PYTHON, READ_RUN);
        allow_path(rules, "/usr/local/lib/libpython3.12.so.1.0", READ_RUN);
        allow_path(rules, "/usr/local/lib/python3.12", READ_TREE);
        allow_path(rules, VERIFIER, LANDLOCK_ACCESS_FS_READ_FILE);
        allow_path(rules, "/opt/sd-dwg/cache/ezdxf/font_manager_cache.json",
                   LANDLOCK_ACCESS_FS_READ_FILE);
        if (normalize) {
            allow_path(rules, INTERMEDIATE, LANDLOCK_ACCESS_FS_READ_FILE);
            allow_path(rules, OUTPUT, WRITE_OUTPUT);
        } else {
            allow_path(rules, OUTPUT, LANDLOCK_ACCESS_FS_READ_FILE);
        }
    }
    if (syscall(SYS_landlock_restrict_self, rules, 0) < 0)
        unavailable();
    close(rules);
}

#define ALLOW(name) \
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##name, 0, 1), \
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)

static void restrict_syscalls(void) {
    /* No sockets, fork/clone, IPC, io_uring, ptrace, mount or signal APIs.
       Landlock additionally restricts the files available through these calls. */
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        ALLOW(read), ALLOW(write), ALLOW(readv), ALLOW(writev), ALLOW(pread64),
        ALLOW(openat), ALLOW(close), ALLOW(lseek), ALLOW(fstat), ALLOW(newfstatat),
        ALLOW(stat), ALLOW(lstat), ALLOW(statx), ALLOW(access), ALLOW(faccessat2),
        ALLOW(getdents64), ALLOW(readlink), ALLOW(readlinkat), ALLOW(getcwd),
        ALLOW(mmap), ALLOW(mprotect), ALLOW(munmap), ALLOW(mremap), ALLOW(msync), ALLOW(brk),
        ALLOW(madvise), ALLOW(arch_prctl), ALLOW(set_tid_address), ALLOW(set_robust_list),
        ALLOW(rseq), ALLOW(futex), ALLOW(getrandom), ALLOW(getpid), ALLOW(gettid),
        ALLOW(getuid), ALLOW(geteuid), ALLOW(getgid), ALLOW(getegid), ALLOW(uname),
        ALLOW(clock_gettime), ALLOW(gettimeofday), ALLOW(sched_getaffinity),
        ALLOW(rt_sigaction), ALLOW(rt_sigprocmask), ALLOW(rt_sigreturn),
        ALLOW(sigaltstack), ALLOW(execve), ALLOW(exit_group), ALLOW(exit),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_ioctl, 0, 4),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, FIOCLEX, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* Python's file objects inspect and set the close-on-exec flag. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_fcntl, 0, 6),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, F_GETFD, 2, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, F_SETFD, 1, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, F_GETFL, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* glibc queries the stack limit during startup. Never allow raising limits. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_prlimit64, 0, 5),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[2])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 3),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[2]) + 4),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    };
    const struct sock_fprog program = {.len = sizeof(filter) / sizeof(filter[0]), .filter = filter};
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program, 0, 0) < 0)
        unavailable();
}

static void check_file(const char *path, off_t expected_size) {
    struct stat info;
    if (lstat(path, &info) < 0 || !S_ISREG(info.st_mode) || info.st_nlink != 1 ||
        info.st_uid != geteuid() || (expected_size >= 0 && info.st_size != expected_size))
        unavailable();
}

int main(int argc, char **argv) {
    if (argc != 3 || getuid() == 0 || geteuid() == 0 || getgid() == 0 || getegid() == 0)
        unavailable();
    char *end;
    const long parent = strtol(argv[2], &end, 10);
    if (*argv[2] == '\0' || *end != '\0' || parent < 1 || parent != getppid() ||
        prctl(PR_SET_PDEATHSIG, SIGKILL, 0, 0, 0) < 0 || parent != getppid())
        unavailable();
    const int legacy = strcmp(argv[1], "legacy") == 0;
    const int normalize = strcmp(argv[1], "normalize") == 0;
    const int convert = legacy || strcmp(argv[1], "convert") == 0;
    const int verify = normalize || strcmp(argv[1], "verify") == 0;
    const int version = strcmp(argv[1], "version") == 0;
    if (!convert && !verify && !version)
        unavailable();

    if (convert)
        check_file(INPUT, -1);
    if (normalize)
        check_file(INTERMEDIATE, -1);
    if (convert || verify)
        check_file(OUTPUT, (convert || normalize) ? 0 : -1);
    if (syscall(SYS_close_range, 3U, ~0U, 0) < 0 ||
        prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0)
        unavailable();
    umask(077);
    limit(RLIMIT_CORE, 0, 0);
    limit(RLIMIT_AS, 768 * MIB, 768 * MIB);
    limit(RLIMIT_FSIZE, 100 * MIB, 100 * MIB);
    limit(RLIMIT_NOFILE, 32, 32);
    limit(RLIMIT_NPROC, 0, 0);
    limit(RLIMIT_CPU, 20, 21);
    alarm(45);

    char *const env[] = {
        "LC_ALL=C", "HOME=/nonexistent", "XDG_CACHE_HOME=/opt/sd-dwg/cache",
        "OPENBLAS_NUM_THREADS=1", "OMP_NUM_THREADS=1", NULL,
    };
    char *const convert_args[] = {
        CONVERTER, "--as", legacy ? "r2000" : "r2018", "--overwrite", "--file", OUTPUT, INPUT, NULL,
    };
    char *const version_args[] = {CONVERTER, "--version", NULL};
    char *const verify_args[] = {PYTHON, "-I", "-B", VERIFIER, OUTPUT, normalize ? INTERMEDIATE : NULL, NULL};
    restrict_files(convert, verify, normalize);
    restrict_syscalls();
    if (verify)
        execve(PYTHON, verify_args, env);
    else
        execve(CONVERTER, convert ? convert_args : version_args, env);
    unavailable();
}
