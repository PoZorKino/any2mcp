#include <stdio.h>
#include <string.h>
#include <unistd.h>

typedef struct {
    int hp;
    int coins;
    float x;
    float y;
    char name[32];
} Player;

Player player = { 100, 0, 0.0f, 0.0f, "hero" };
int frame = 0;

void damage(int amount) {
    player.hp -= amount;
    if (player.hp < 0) player.hp = 0;
}

void teleport(float x, float y) {
    player.x = x;
    player.y = y;
}

int add_coins(int amount) {
    player.coins += amount;
    return player.coins;
}

const char *player_name(void) {
    return player.name;
}

void tick(void) {
    frame++;
    player.x += 0.5f;
    if (frame % 40 == 0) player.coins++;
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    for (;;) {
        tick();
        if (frame % 20 == 0)
            printf("frame=%d hp=%d coins=%d pos=(%.1f, %.1f)\n", frame, player.hp, player.coins, player.x, player.y);
        usleep(50000);
    }
}
