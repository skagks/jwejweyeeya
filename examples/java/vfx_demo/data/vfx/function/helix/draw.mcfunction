# 매크로 함수: $(a) $(b) 각도, $(y) 높이
$execute positioned ~ ~$(y) ~ rotated $(a) 0 run particle minecraft:end_rod ^ ^ ^1.1 0 0 0 0 1 force
$execute positioned ~ ~$(y) ~ rotated $(a) 0 run particle minecraft:dust{color:[1.0,0.42,0.86],scale:1.1} ^ ^ ^1.1 0.03 0.03 0.03 0 3 force
$execute positioned ~ ~$(y) ~ rotated $(b) 0 run particle minecraft:end_rod ^ ^ ^1.1 0 0 0 0 1 force
$execute positioned ~ ~$(y) ~ rotated $(b) 0 run particle minecraft:dust{color:[0.45,0.7,1.0],scale:1.1} ^ ^ ^1.1 0.03 0.03 0.03 0 3 force
