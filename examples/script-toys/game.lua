game = { turn = 0, player = { name = "druid", hp = 100, forms = { "bear", "cat" } } }
function heal(n) game.player.hp = math.min(100, game.player.hp + n) return game.player.hp end
local t = (vim.uv or vim.loop).new_timer()
t:start(0, 50, vim.schedule_wrap(function() game.turn = game.turn + 1 end))
