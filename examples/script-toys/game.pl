use strict;
use warnings;
$| = 1;
our %player = (name => "rogue", hp => 100, gold => 0, items => ["dagger"]);
our $turn = 0;
sub heal { my ($n) = @_; $player{hp} = $player{hp} + $n > 100 ? 100 : $player{hp} + $n; return $player{hp} }
while (1) {
    $turn++;
    $player{gold}++ if $turn % 20 == 0;
    print "turn=$turn gold=$player{gold}\n" if $turn % 40 == 0;
    select(undef, undef, undef, 0.05);
}
