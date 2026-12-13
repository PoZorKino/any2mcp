#include <SDL2/SDL.h>
#include <GL/gl.h>
#include <stdio.h>
#include <stdlib.h>

#define W 320
#define H 240
#define COINS 5

static float px = 40, py = 120;
static int score = 0;
static float cx[COINS], cy[COINS];
static int alive[COINS];

static void rect(float x, float y, float s, float r, float g, float b) {
    glColor3f(r, g, b);
    glBegin(GL_QUADS);
    glVertex2f(x - s, y - s);
    glVertex2f(x + s, y - s);
    glVertex2f(x + s, y + s);
    glVertex2f(x - s, y + s);
    glEnd();
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    SDL_Init(SDL_INIT_VIDEO);
    SDL_Window *win = SDL_CreateWindow("gltoy", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, W, H, SDL_WINDOW_OPENGL);
    SDL_GL_CreateContext(win);
    SDL_GL_SetSwapInterval(1);
    for (int i = 0; i < COINS; i++) {
        cx[i] = 100 + i * 45;
        cy[i] = 40 + (i * 67) % 160;
        alive[i] = 1;
    }
    for (int running = 1; running;) {
        SDL_Event e;
        while (SDL_PollEvent(&e))
            if (e.type == SDL_QUIT) running = 0;
        const Uint8 *k = SDL_GetKeyboardState(NULL);
        float speed = 2.0f;
        if (k[SDL_SCANCODE_LEFT]) px -= speed;
        if (k[SDL_SCANCODE_RIGHT]) px += speed;
        if (k[SDL_SCANCODE_UP]) py -= speed;
        if (k[SDL_SCANCODE_DOWN]) py += speed;
        if (px < 8) px = 8;
        if (px > W - 8) px = W - 8;
        if (py < 8) py = 8;
        if (py > H - 8) py = H - 8;
        for (int i = 0; i < COINS; i++) {
            if (alive[i] && abs((int)(px - cx[i])) < 12 && abs((int)(py - cy[i])) < 12) {
                alive[i] = 0;
                score++;
                printf("coin! score=%d\n", score);
            }
        }
        int w, h;
        SDL_GL_GetDrawableSize(win, &w, &h);
        glViewport(0, 0, w, h);
        glMatrixMode(GL_PROJECTION);
        glLoadIdentity();
        glOrtho(0, W, H, 0, -1, 1);
        glClearColor(0.08f, 0.09f, 0.14f, 1);
        glClear(GL_COLOR_BUFFER_BIT);
        for (int i = 0; i < COINS; i++)
            if (alive[i]) rect(cx[i], cy[i], 5, 1.0f, 0.8f, 0.2f);
        rect(px, py, 8, 0.3f, 0.7f, 1.0f);
        for (int i = 0; i < score; i++) rect(10 + i * 12, 10, 4, 1.0f, 0.8f, 0.2f);
        SDL_GL_SwapWindow(win);
    }
    SDL_Quit();
    return 0;
}
