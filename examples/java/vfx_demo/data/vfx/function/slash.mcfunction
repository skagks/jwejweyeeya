# 플레이어 앞을 비스듬히 가르는 검기 — 5틱 동안 휘두릅니다.
# 사용법: /execute as <플레이어> at @s run function vfx:slash
summon marker ~ ~ ~ {Tags:["vfx.slash"]}
execute anchored eyes positioned ^ ^-0.25 ^0.4 rotated ~-75 ~-22 run tp @e[type=marker,tag=vfx.slash,limit=1,sort=nearest] ~ ~ ~ ~ ~
scoreboard players set #slash vfx.t 0
playsound minecraft:entity.player.attack.sweep player @a ~ ~ ~ 1 0.8
function vfx:slash/tick
