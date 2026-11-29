particle minecraft:explosion_emitter ~ ~0.5 ~ 0 0 0 0 1 force
particle minecraft:flash ~ ~1 ~ 0 0 0 0 1 force
particle minecraft:lava ~ ~0.3 ~ 0.6 0.2 0.6 0 30 force
particle minecraft:campfire_cosy_smoke ~ ~0.4 ~ 1.4 0.3 1.4 0.03 24 force
particle minecraft:block{block_state:"minecraft:dirt"} ~ ~0.2 ~ 1 0.3 1 0.4 80 force
playsound minecraft:entity.generic.explode block @a ~ ~ ~ 2 0.8
title @a actionbar {"text":"쾅!","color":"gold"}
summon marker ~ ~ ~ {Tags:["vfx.ring"]}
data modify storage vfx:meteor r set value 0.6
kill @e[type=marker,tag=vfx.target]
kill @s
