$particle minecraft:dust{color:[1.0,0.62,0.2],scale:1.6} ^ ^0.15 ^$(r) 0.05 0 0.05 0 1 force
$particle minecraft:cloud ^ ^0.1 ^$(r) 0.1 0.05 0.1 0.01 1 force
scoreboard players add #ri vfx.t 1
$execute if score #ri vfx.t matches ..35 rotated ~10 ~ run function vfx:meteor/ring_step {r:$(r)}
