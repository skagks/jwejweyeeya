# 플레이어 앞 7칸 지점으로 운석이 떨어져 폭발합니다.
execute positioned ^ ^ ^7 run summon marker ~ ~ ~ {Tags:["vfx.target"]}
execute positioned ^ ^ ^7 run summon marker ~5 ~16 ~-4 {Tags:["vfx.meteor"]}
execute as @e[type=marker,tag=vfx.meteor] at @s facing entity @e[type=marker,tag=vfx.target,limit=1] feet run tp @s ~ ~ ~ ~ ~
title @a title {"text":"METEOR","color":"gold"}
title @a subtitle {"text":"운석 낙하","color":"red"}
function vfx:meteor/tick
