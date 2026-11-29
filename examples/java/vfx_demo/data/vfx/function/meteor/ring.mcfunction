# 충격파: 매 틱 반지름을 키우며 원을 그립니다 (매크로 + 재귀 회전)
scoreboard players set #ri vfx.t 0
execute rotated 0 0 run function vfx:meteor/ring_step with storage vfx:meteor
execute store result score #r vfx.t run data get storage vfx:meteor r 100
scoreboard players add #r vfx.t 45
execute store result storage vfx:meteor r double 0.01 run scoreboard players get #r vfx.t
execute if score #r vfx.t matches 520.. run kill @s
