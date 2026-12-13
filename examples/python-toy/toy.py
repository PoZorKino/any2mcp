import random
import time


class Player:
    def __init__(self):
        self.hp = 100
        self.gold = 0
        self.x = 0.0
        self.inventory = ["sword"]

    def heal(self, amount):
        self.hp = min(100, self.hp + amount)
        return self.hp


class Game:
    def __init__(self):
        self.player = Player()
        self.turn = 0
        self.enemies = [{"name": "slime", "hp": 10}, {"name": "bat", "hp": 6}]

    def tick(self):
        self.turn += 1
        self.player.x += 0.5
        if self.turn % 20 == 0:
            self.player.gold += random.randint(1, 3)


game = Game()

if __name__ == "__main__":
    while True:
        game.tick()
        if game.turn % 40 == 0:
            print(f"turn={game.turn} hp={game.player.hp} gold={game.player.gold}", flush=True)
        time.sleep(0.05)
