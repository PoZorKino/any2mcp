player_name=bard
player_hp=100
player_songs=3
turn=0
heal() { player_hp=$(( player_hp + $1 > 100 ? 100 : player_hp + $1 )); echo "$player_hp"; }
while true; do
  turn=$((turn + 1))
  if (( turn % 40 == 0 )); then echo "turn=$turn hp=$player_hp"; fi
  read -r -t 0.05 _ 2>/dev/null
done
