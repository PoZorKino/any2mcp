#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct {
    char name[24];
    int hp;
    int ammo;
    float x;
    float y;
} Player;

typedef struct {
    int level;
    int frame;
    Player *player;
} World;

World *world;

static void tick(void) {
    world->frame++;
    world->player->x += 0.25f;
    if (world->frame % 40 == 0) world->player->ammo--;
    if (world->player->ammo < 0) world->player->ammo = 99;
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    for (int i = 0; i < 64; i++) free(malloc(64 + i * 16));
    world = calloc(1, sizeof(World));
    world->level = 1;
    world->player = calloc(1, sizeof(Player));
    strcpy(world->player->name, "scout");
    world->player->hp = 75;
    world->player->ammo = 30;
    for (;;) {
        tick();
        if (world->frame % 20 == 0)
            printf("frame=%d hp=%d ammo=%d x=%.1f\n", world->frame, world->player->hp, world->player->ammo, world->player->x);
        usleep(50000);
    }
}
