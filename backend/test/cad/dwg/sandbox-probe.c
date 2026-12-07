#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

/* This binary replaces the converter in the qualification-only launcher.
   Run it in a network-enabled container to test the inner sandbox. */
int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--version") == 0) {
        puts("dwg2dxf 0.15");
        return 0;
    }
    const int in = open("original.dwg", O_RDONLY);
    char input[7];
    if (in < 0 || read(in, input, sizeof(input)) != sizeof(input))
        return 2;
    close(in);
    switch (input[6]) {
    case 'S':
        /* Exercise both filesystem and syscall restrictions with real operations. */
        if (getuid() == 0 || getenv("DWG_TEST_SECRET") != NULL ||
            socket(AF_INET, SOCK_STREAM, 0) != -1 || errno != EPERM ||
            socket(AF_UNIX, SOCK_STREAM, 0) != -1 || errno != EPERM ||
            syscall(SYS_fork) != -1 || errno != EPERM ||
            syscall(SYS_clone3, NULL, 0) != -1 || errno != EPERM ||
            open("/outside-secret", O_RDONLY) != -1 || errno != EACCES ||
            open("/proc/self/environ", O_RDONLY) != -1 || errno != EACCES ||
            open("original.dwg", O_WRONLY) != -1 || errno != EACCES ||
            open("unexpected.dxf", O_CREAT | O_WRONLY, 0600) != -1 || errno != EACCES ||
            unlink("original.dwg") != -1 || errno != EPERM ||
            read(3, input, 1) != -1 || errno != EBADF ||
            mmap(NULL, 800UL * 1024 * 1024, PROT_READ | PROT_WRITE,
                 MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) != MAP_FAILED || errno != ENOMEM) {
            return 3;
        }
        puts("limits enforced");
        break;
    case 'T':
        puts("started");
        fflush(stdout);
        for (;;)
            __asm__ volatile("" ::: "memory");
    case 'F': {
        const int out = open("derived.dxf", O_WRONLY);
        if (out < 0 || lseek(out, 100 * 1024 * 1024, SEEK_SET) < 0)
            return 4;
        return write(out, "!", 1) < 0 ? 5 : 6;
    }
    case 'L':
        for (int i = 0; i < 6000; i++)
            puts("bounded stdout log");
        return 0;
    case 'W':
        fputs("Warning: diagnostic with drawing data\n", stderr);
        break;
    case 'G': {
        const int source = open("original.dwg", O_RDONLY);
        const int target = open("derived.dxf", O_WRONLY);
        if (source < 0 || target < 0 || lseek(source, (off_t)sizeof(input), SEEK_SET) < 0)
            return 9;
        char buffer[8192];
        ssize_t length;
        while ((length = read(source, buffer, sizeof(buffer))) > 0)
            if (write(target, buffer, length) != length)
                return 10;
        return length < 0 ? 11 : 0;
    }
    default:
        break;
    }
    FILE *out = fopen("derived.dxf", "wb");
    if (out == NULL)
        return 7;
    if (input[6] == 'B')
        fputs("AutoCAD Binary DXF\r\n\032", out);
    else
        fputs("0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1032\n", out);
    return fclose(out) == 0 ? 0 : 8;
}
