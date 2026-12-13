#!/bin/sh
cd "$(dirname "$0")" && gcc -O0 -g -rdynamic -no-pie -o toy toy.c
