game = {
  turn = 0,
  player = { name = "knight", hp = 100, gold = 0, x = 0, inventory = { "sword", "shield" } },
  enemies = { { name = "slime", hp = 10 }, { name = "bat", hp = 6 } },
}

function heal(amount)
  game.player.hp = math.min(100, game.player.hp + amount)
  return game.player.hp
end

function update()
  game.turn = game.turn + 1
  game.player.x = game.player.x + 0.5
  if game.turn % 20 == 0 then
    game.player.gold = game.player.gold + 1
  end
  if game.turn % 40 == 0 then
    print(string.format("turn=%d hp=%d gold=%d", game.turn, game.player.hp, game.player.gold))
  end
end
