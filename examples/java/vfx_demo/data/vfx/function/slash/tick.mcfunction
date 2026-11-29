# 매 틱 호의 일부를 그리고, 끝나면 마커를 지웁니다.
execute as @e[type=marker,tag=vfx.slash] at @s run function vfx:slash/segment
scoreboard players add #slash vfx.t 1
execute if score #slash vfx.t matches ..4 run schedule function vfx:slash/tick 1t
execute if score #slash vfx.t matches 5.. run kill @e[type=marker,tag=vfx.slash]
