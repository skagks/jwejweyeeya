# 불꽃 꼬리를 남기며 바라보는 방향으로 전진, 땅에 닿으면 폭발
particle minecraft:flame ~ ~ ~ 0.18 0.18 0.18 0.02 14 force
particle minecraft:large_smoke ~ ~ ~ 0.25 0.25 0.25 0.01 3 force
particle minecraft:lava ~ ~ ~ 0 0 0 0 1 force
particle minecraft:dust{color:[1.0,0.5,0.1],scale:2.5} ^ ^ ^-0.4 0.1 0.1 0.1 0 4 force
tp @s ^ ^ ^0.9
execute at @s unless block ~ ~-0.1 ~ minecraft:air run function vfx:meteor/impact
