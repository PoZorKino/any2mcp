#include <stdio.h>
#include <unistd.h>
#include <lua.h>
#include <lauxlib.h>
#include <lualib.h>

int main(int argc, char **argv) {
    setvbuf(stdout, NULL, _IONBF, 0);
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);
    if (luaL_dofile(L, argc > 1 ? argv[1] : "game.lua")) {
        fprintf(stderr, "%s\n", lua_tostring(L, -1));
        return 1;
    }
    for (;;) {
        lua_getglobal(L, "update");
        if (lua_pcall(L, 0, 0, 0)) {
            fprintf(stderr, "%s\n", lua_tostring(L, -1));
            lua_pop(L, 1);
        }
        usleep(50000);
    }
}
