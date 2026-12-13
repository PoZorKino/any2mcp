const game = {
  turn: 0,
  player: { name: "ranger", hp: 100, arrows: 20, pos: { x: 0, y: 0 } },
  enemies: [{ name: "wolf", hp: 12 }, { name: "spider", hp: 5 }],
  heal(n) {
    this.player.hp = Math.min(100, this.player.hp + n);
    return this.player.hp;
  },
};
globalThis.game = game;
setInterval(() => {
  game.turn++;
  game.player.pos.x += 0.5;
  if (game.turn % 40 === 0) console.log(`turn=${game.turn} hp=${game.player.hp}`);
}, 50);
