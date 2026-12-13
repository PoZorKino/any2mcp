let g:game = {'turn': 0, 'player': {'name': 'cleric', 'hp': 100, 'spells': ['light', 'cure']}}
function! Heal(n) abort
  let g:game.player.hp = min([100, g:game.player.hp + a:n])
  return g:game.player.hp
endfunction
function! Tick(t) abort
  let g:game.turn += 1
endfunction
call timer_start(50, 'Tick', {'repeat': -1})
