https://skagks.github.io/jwejweyeeya/

# MC VFX 뷰어

마인크래프트를 켜지 않고 **데스크탑·모바일 브라우저에서 바로** 마인크래프트 VFX(파티클 이펙트)를 재생해 보는 웹 뷰어입니다.
VFX 제작을 의뢰할 때, 제작자가 보낸 파일(또는 링크)을 열기만 하면 게임과 같은 크기·속도로 이펙트를 확인할 수 있습니다.

- **Bedrock Edition** 파티클 (`.particle.json`, Snowstorm/Blockbench로 만든 파일) — Molang, 커브, 이벤트, 하위 이펙트, 충돌, 플립북 텍스처까지 재생
- **Java Edition** 데이터팩 (`.mcfunction`) — `particle` 명령어를 게임처럼 실행해 20틱/초로 시뮬레이션
- 설치·빌드 없음. 정적 파일만 올리면 되는 웹페이지 (GitHub Pages로 무료 호스팅 가능)

## 의뢰인: 이렇게 보면 됩니다

1. 뷰어 페이지를 엽니다 (휴대폰도 됩니다).
2. 제작자에게 받은 파일을 **끌어다 놓거나** 오른쪽 위 **열기**를 누릅니다. `.zip`, `.mcpack`, `.mcaddon` 압축 파일을 그대로 열어도 됩니다.
3. 왼쪽(휴대폰은 아래쪽) **이펙트** 목록에서 재생할 이펙트를 고릅니다.
4. 아래 재생 바에서 일시정지 · 처음부터 · 한 틱씩 넘기기 · ¼~2배속 · 반복을 조절합니다.
5. **장면** 탭에서 낮/밤/검정/크로마키 배경, 카메라 각도(1인칭 포함)를 바꿔 봅니다.
6. **녹화**를 누르면 이펙트를 처음부터 재생하며 영상(mp4/webm)으로 저장합니다. 피드백할 때 스크린샷(📷)도 쓸 수 있습니다.

> 플레이어 크기의 회색 모형이 기준점(플레이어 발 위치)에 서 있어서 이펙트 크기를 가늠할 수 있습니다. 발밑 노란 화살표가 플레이어가 바라보는 방향입니다.

### 조작

| | 데스크탑 | 모바일 |
|---|---|---|
| 회전 | 왼쪽 드래그 | 한 손가락 드래그 |
| 이동 | 오른쪽 드래그 | 두 손가락 드래그 |
| 확대/축소 | 휠 | 핀치 |
| 재생/일시정지 | `Space` | ▶ 버튼 |
| 처음부터 / 한 틱 | `R` / `.` | 버튼 |
| 카메라 프리셋 | `1`~`6` | 장면 탭 |
| 패널 숨기기 | `H` | 패널 손잡이 탭 |

## 제작자: 이렇게 보내 주세요

### Bedrock (애드온 파티클)
리소스팩 폴더 구조 그대로 압축해서 보내면 됩니다.

```
my_pack.zip
├─ particles/slash.particle.json      ← "identifier": "abc:slash"
└─ textures/particle/slash.png         ← "texture": "textures/particle/slash"
```

- 텍스처는 JSON의 `basic_render_parameters.texture` 경로로 찾습니다(.png/.tga/.jpg). 폴더 없이 파일만 보내도 파일 이름이 같으면 찾아 줍니다.
- 바닐라 텍스처 `textures/particle/particles`, `flame_atlas`, `soul`, `campfire_smoke`는 내장되어 있습니다.
- 이벤트로 띄우는 하위 이펙트(`particle_effect`)도 같은 압축 파일에 넣어 주세요.

### Java (데이터팩)
데이터팩을 통째로 압축해서 보내고, **실행할 함수 이름**을 알려 주세요.

```
my_datapack.zip
├─ pack.mcmeta
└─ data/abc/function/skill/fireball.mcfunction   ← "abc:skill/fireball"
```

- 뷰어는 함수를 `/execute as <플레이어> at @s run function ...` 처럼 **플레이어가 실행한 것으로** 돌립니다(명령어 탭에서 서버 실행으로 바꿀 수 있음).
- `#minecraft:load`, `#minecraft:tick` 함수 태그도 실행합니다. 아이템 사용 등 게임 안 조건으로 발동하는 스킬은 **명령어 탭**에 `scoreboard players set @s 사용 1` 같은 명령을 넣어 직접 발동시키면 됩니다.
- 커스텀 파티클 텍스처(리소스팩)가 있다면 같이 넣어 주세요. `assets/minecraft/textures/particle/*.png`, `assets/minecraft/particles/*.json`을 찾아 적용합니다.
- 다른 함수가 부르지 않는 함수가 목록 위쪽에 "실행할 이펙트" 후보로 나옵니다.

### 지원하는 Java 명령어
`particle`(1.20.5 이전 문법 `dust 1 0 0 1`과 이후 문법 `dust{color:[1,0,0],scale:1}` 모두), `execute`(as · at · positioned · rotated · facing · anchored · align · in · summon · if/unless score|entity|block|data|function · store result/success · run), `function`(매크로 `$(...)`, `with storage`), `return`, `schedule`, `scoreboard`, `summon`, `kill`, `tp`/`teleport`, `rotate`, `tag`, `data`, `random`, `setblock`, `fill`, `title`, `tellraw`, `say`, `playsound`(이름만 표시).
로컬 좌표 `^ ^ ^`, 엔티티 선택자 인자(type, tag, name, distance, limit, sort, scores, nbt, x/y/z/dx/dy/dz)를 지원합니다.
`block_display` / `item_display` / `text_display`는 변환(transformation)·보간(interpolation)까지 재생하지만, 블록·아이템 모델은 **색 블록으로 근사**합니다.

### 알아 둘 점
- Java 파티클의 움직임(수명, 중력, 마찰, `count`/`delta`/`speed` 처리)은 게임 코드를 따라 구현했지만, **파티클 그림은 뷰어가 직접 그린 근사치**입니다(모장 텍스처를 포함하지 않음). 게임과 똑같은 그림으로 보고 싶다면 바닐라 리소스팩(또는 마인크래프트 `.jar`)의 `assets/minecraft/textures/particle` 폴더를 함께 열면 그대로 바뀝니다.
- 바닥은 y=0 평지(잔디), 플레이어는 (0.5, 0, 0.5)에 서 있습니다. 블록 충돌은 바닥과 `setblock`/`fill`로 놓은 블록 판정만 합니다.
- `bubble`처럼 게임에서도 물속에서만 보이는 파티클은 보이지 않습니다(로그 탭에 안내).
- 지원하지 않는 명령이나 오류는 **로그** 탭에 함수 이름과 줄 번호와 함께 표시됩니다.

## 모드 미리보기 (코드로 그리는 VFX)

모드의 VFX는 데이터 파일이 아니라 Java 코드가 게임 안에서 직접 그립니다. 이런 VFX는 일반적으로 브라우저에서 재생할 수 없어서, 모드마다 그리는 코드를 웹용으로 옮긴 **모드 플러그인**(`js/mods/<모드>/`)을 둡니다. 모드 소스 zip을 열면 해당 플러그인이 자동으로 켜집니다.

현재 플러그인: **앱솔루트 보스** (`com/absolute/...`, NeoForge 1.21.1)

- **모션**: `AbsoluteAnimations.java`의 키프레임을 **열 때마다 직접 읽습니다.** 애니메이션 값을 고친 뒤 zip을 다시 열면 바로 반영됩니다. 보스 스킨도 zip 안의 `absolute.png`를 씁니다.
- **패턴**: 보스 AI(`AbsoluteEntity`)를 옮겨서 공격 동작, VFX, 효과음, 이동이 게임과 같은 타이밍으로 함께 재생됩니다. 플레이어는 제자리에 서 있는 더미이고 피해는 받지 않습니다.
- **VFX 단독**: `VfxRenderer`의 이펙트를 종류별로 따로 볼 수 있습니다.
- 효과음은 zip 안의 `.ogg`와 `sounds.json`을 씁니다. iPhone Safari는 `.ogg`를 재생하지 못해서 소리 없이 이름만 표시합니다.

알아 둘 점:
- 텍스처·사운드·애니메이션 수치는 저장소에 넣지 않고 열린 zip에서 읽습니다. 하지만 **그리는 코드와 보스 AI는 Java에서 옮긴 사본**이라, `VfxRenderer.java`나 `AbsoluteEntity.java`를 크게 고치면 플러그인도 다시 옮겨야 합니다.
- 공유 링크에는 모드 파일이 너무 커서 담기지 않습니다. 받는 사람도 같은 zip을 열어야 합니다.

## 공유 링크

**공유** 버튼을 누르면 지금 열린 파일 전체가 압축되어 링크(`#b=...`) 안에 들어갑니다. 파일이 서버에 올라가지 않고, 링크만 보내면 상대방 휴대폰에서도 바로 재생됩니다. 배경·카메라·선택한 이펙트도 함께 저장됩니다.

파일이 커서 링크가 너무 길면 파일을 CORS가 허용된 곳(GitHub 저장소 등)에 올리고 주소를 붙여 공유하세요.

```
https://<뷰어 주소>/?src=https://raw.githubusercontent.com/<사용자>/<저장소>/main/my_vfx.zip&play=abc:slash
```

| 파라미터 | 설명 |
|---|---|
| `src` | 불러올 파일 주소(.zip/.mcpack/.json/.mcfunction/.png). 여러 번 쓸 수 있음 |
| `play` | 처음 재생할 이펙트 identifier 또는 함수 ID |
| `ex` | `gallery.json`의 예제 id |
| `sky` | `day` · `sunset` · `night` · `black` · `green` |
| `ground` | `grass` · `stone` · `dark` · `none` |
| `cam` | `default` · `front` · `side` · `back` · `top` · `fp` |
| `mode`, `interval` | Java 실행 방식 `once` · `repeat` · `tick`, 반복 간격(틱) |
| `yaw`, `pitch` | 플레이어 방향 |
| `speed` | 재생 속도 (`0.25` ~ `2`) |
| `ui=min` | 패널 없이 화면만 (포트폴리오 임베드·발표용) |

## 납품물을 갤러리에 올리기

저장소에 파일을 넣고 `gallery.json`에 항목을 추가하면 뷰어 첫 화면 **예제 · 갤러리**에 카드로 나타납니다. 링크는 `?ex=<id>`로 짧게 공유됩니다.

```json
{
  "id": "fireball-v2",
  "edition": "java",
  "title": "파이어볼 2차 수정본",
  "desc": "꼬리 길이 늘림, 폭발 링 추가",
  "files": ["deliveries/fireball/pack.mcmeta", "deliveries/fireball/data/abc/function/fireball.mcfunction"],
  "play": "abc:fireball"
}
```

## 배포 (GitHub Pages)

1. 이 저장소의 **Settings → Pages**에서 *Build and deployment*를 **Deploy from a branch**, 브랜치를 이 코드가 있는 브랜치, 폴더를 `/ (root)`로 지정합니다.
2. 잠시 후 `https://<사용자>.github.io/<저장소>/`에서 열립니다.

다른 정적 호스팅(Netlify, Cloudflare Pages, 일반 웹서버)에 폴더째 올려도 됩니다. 로컬에서 볼 때는 파일을 더블클릭하지 말고 간단한 서버로 여세요: `python3 -m http.server` 후 `http://localhost:8000`.

## 구조

```
index.html, css/app.css     화면(UI)
js/app.js                   UI·불러오기·재생 제어·공유
js/viewport.js              three.js 장면(하늘, 잔디 바닥, 기준 모형, 카메라)
js/vfs.js                   가상 파일 시스템(zip/mcpack 해제, TGA 디코딩, 주석 있는 JSON)
js/bedrock.js               Bedrock 파티클 재생(Wintersky)
js/java/runtime.js          Java 명령어 실행기(execute, 선택자, 스코어보드, 스케줄, 매크로...)
js/java/particles.js        Java 파티클 물리·종류별 동작
js/java/sprites.js          파티클 그림(직접 그린 픽셀 아트 아틀라스)
js/java/renderer.js         GPU 인스턴싱 빌보드
js/java/view.js             setblock 블록, 디스플레이 엔티티, 보조 표시
js/mods/mc.js               마인크래프트 렌더링 API 흉내(PoseStack, VertexConsumer, RenderType, ModelPart)
js/mods/world.js            Level/Entity/RandomSource 흉내 (모드 로직 실행용)
js/mods/absolute/           앱솔루트 보스 모드 플러그인 (모션 파서, 보스 렌더러, VFX, AI)
examples/                   예제 (Bedrock 리소스팩, Java 데이터팩)
gallery.json                갤러리 목록
```

외부 라이브러리는 CDN(jsDelivr)에서 고정 버전으로 불러옵니다: [three.js](https://threejs.org) r134 (MIT), [Wintersky](https://github.com/JannisX11/wintersky) 1.4.0 (MIT, Bedrock 파티클 엔진), molangjs (MIT), tinycolor2 (MIT), [fflate](https://github.com/101arrowz/fflate) (MIT).
Minecraft는 Mojang Studios의 상표이며, 이 프로젝트는 Mojang/Microsoft와 관련이 없습니다.
