#define _GNU_SOURCE
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* Small parent for wait4 so Python's RSS does not set the measurement floor. */
int main(int argc, char **argv) {
    if (argc != 2)
        return 2;
    const pid_t parent = getpid();
    struct timespec start, finish;
    clock_gettime(CLOCK_MONOTONIC, &start);
    const pid_t pid = fork();
    if (pid < 0)
        return 2;
    if (pid == 0) {
        char parent_arg[24];
        snprintf(parent_arg, sizeof(parent_arg), "%ld", (long)parent);
        dup2(STDERR_FILENO, STDOUT_FILENO);
        execl("/opt/sd-dwg/bin/dwg-sandbox", "dwg-sandbox", argv[1], parent_arg, (char *)NULL);
        _exit(127);
    }
    int status;
    struct rusage usage;
    if (wait4(pid, &status, 0, &usage) != pid)
        return 2;
    clock_gettime(CLOCK_MONOTONIC, &finish);
    const double elapsed = (finish.tv_sec - start.tv_sec) * 1000.0 +
                           (finish.tv_nsec - start.tv_nsec) / 1000000.0;
    printf("{\"exit\":%d,\"ms\":%.2f,\"peakRssKiB\":%ld}\n",
           WIFEXITED(status) ? WEXITSTATUS(status) : -WTERMSIG(status), elapsed, usage.ru_maxrss);
    return 0;
}
