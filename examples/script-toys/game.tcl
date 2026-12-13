array set player {name wizard hp 100 mana 50 x 0}
set turn 0
proc heal {n} {
    global player
    set player(hp) [expr {min(100, $player(hp) + $n)}]
    return $player(hp)
}
proc tick {} {
    global player turn
    incr turn
    set player(x) [expr {$player(x) + 1}]
    if {$turn % 20 == 0} { puts "turn=$turn hp=$player(hp)" }
    after 50 tick
}
tick
vwait forever
