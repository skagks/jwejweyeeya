# 각도·높이를 storage에 계산해 두고 매크로로 그립니다. 스케줄은 서버 위치에서 실행되므로 @p 기준으로 다시 잡습니다.
execute store result storage vfx:helix a int 14 run scoreboard players get #h vfx.h
scoreboard players operation #h2 vfx.h = #h vfx.h
scoreboard players operation #h2 vfx.h *= #14 vfx.h
scoreboard players add #h2 vfx.h 180
execute store result storage vfx:helix b int 1 run scoreboard players get #h2 vfx.h
execute store result storage vfx:helix y double 0.055 run scoreboard players get #h vfx.h
execute at @p run function vfx:helix/draw with storage vfx:helix
scoreboard players add #h vfx.h 1
execute if score #h vfx.h matches ..36 run schedule function vfx:helix/loop 1t
execute if score #h vfx.h matches 37 at @p run function vfx:helix/finish
