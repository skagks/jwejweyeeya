execute as @e[type=marker,tag=vfx.meteor] at @s run function vfx:meteor/fly
execute as @e[type=marker,tag=vfx.ring] at @s run function vfx:meteor/ring
execute if entity @e[type=marker,tag=vfx.meteor] run schedule function vfx:meteor/tick 1t
execute if entity @e[type=marker,tag=vfx.ring] run schedule function vfx:meteor/tick 1t
