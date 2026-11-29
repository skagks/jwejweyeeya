# 마커가 조금씩 회전하면서 칼날 끝을 따라 점을 찍습니다 (재귀).
particle minecraft:end_rod ^ ^ ^2.5 0 0 0 0 1 force
particle minecraft:dust_color_transition{from_color:[0.62,0.93,1.0],to_color:[0.18,0.3,0.95],scale:1.3} ^ ^ ^2.25 0.02 0.02 0.02 0 2 force
particle minecraft:dust{color:[0.9,0.98,1.0],scale:0.7} ^ ^ ^1.95 0.02 0.02 0.02 0 1 force
particle minecraft:electric_spark ^ ^ ^2.7 0.05 0.05 0.05 0.15 1 force
tp @s ~ ~ ~ ~3 ~1
scoreboard players add #seg vfx.t 1
execute if score #seg vfx.t matches ..10 at @s run function vfx:slash/step
