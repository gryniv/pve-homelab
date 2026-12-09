# Хуки

Те, що потрібно домашній лабораторії поза самим меню: хукскрипти Proxmox, параметри модулів ядра,
файли в контейнерах і гостях. Разом із меню жоден не ставиться. Кожен ставиться або знімається однією
командою на хості Proxmox (від root):

```bash
/opt/pve-homelab/hooks/hooks.sh list
/opt/pve-homelab/hooks/hooks.sh install gpu-share
/opt/pve-homelab/hooks/hooks.sh remove gpu-share
```

Значення цього хоста (id VM, PCI-адреса відеокарти, контейнери, ім'я сайту) живуть у
`/etc/pve-homelab/hooks.env`, ніколи не в репозиторії. Перший запуск створює його з
[`hooks.env.example`](hooks.env.example) і зупиняється, щоб ти його заповнив. Повторне встановлення
переписує ті самі файли; файл, що відрізнявся, лишається поруч як `*.bak-<дата>`.

| Хук | Для чого | Куди пише |
|---|---|---|
| [gpu-share](#gpu-share) | одна дискретна відеокарта для Windows-VM, а поки вони вимкнені — для контейнера | `/var/lib/vz/snippets`, `/etc/modprobe.d`, `/etc/udev/rules.d`, `hookscript` VM, контейнер |
| [asr-idle](#asr-idle) | модель розпізнавання йде з пам'яті, коли ніхто не транскрибує | `docker-compose.override.yml` контейнера |
| [ttm-pool](#ttm-pool) | драйвер GPU тримає щонайбільше 2 ГіБ звільненої пам'яті | `/etc/modprobe.d/ttm.conf` |
| [hibernate-vms](#hibernate-vms) | запущені VM засинають на диск, коли хост вимикається | `/usr/local/bin`, юніт systemd |
| [caddy-devices](#caddy-devices) | вебка пристроїв на власному імені сайту | `Caddyfile` контейнера з Caddy |
| [guest-sw-cursor](#guest-sw-cursor) | один курсор, що рухається, у Linux-VM, показаній у меню | `~/.config/environment.d` користувача в гості |

## gpu-share

Дискретна карта NVIDIA цілком іде у Windows-VM (`GPU_VMS`, passthrough), а поки вони вимкнені, нею
користується контейнер (`ASR_CT`: WhisperX для Speakr). VM отримують хукскрипт `gpu-share.sh`:

- **pre-start**: WhisperX контейнера переходить на процесор (`asr-mode cpu`; транскрипція, що йде,
  переривається), хук до 30 с чекає, поки `/dev/nvidia*` звільниться (через 20 с вбиває те, що його
  тримає), і відв'язує карту від драйвера nvidia. Proxmox прив'язує її до vfio-pci.
- **post-stop**: якщо інша VM з `GPU_VMS` не працює, карта повертається до nvidia, а WhisperX — на
  відеокарту (`asr-mode gpu`).

Ставляться також:

- `nvidia-compute-only.conf`: модулі дисплея NVIDIA (`nvidia_drm`, `nvidia_modeset`) на хості не
  вантажаться. При поверненні карти з VM вони обробили hotplug монітора й поклали хост. Установник
  оновлює initramfs, бо модулі звідти проходять повз правило; якщо `lsmod | grep nvidia_` їх показує,
  перезавантаж хост раз. Поки вони завантажені, хук карту не повертає.
- `blacklist-nouveau.conf` і `70-nvidia.rules`: вузли пристрою для контейнерів, відкриті для них.
- `asr-mode gpu|cpu|auto` у контейнері, поруч із його `docker-compose.yml`: запускає `whisperx-gpu`
  або `whisperx-cpu` (профілі compose `gpu` / `cpu`) і зупиняє інший.

Журнал: `journalctl -t gpu-share`.

## asr-idle

WhisperX ([whisperx-asr-service](https://github.com/murtaza-nasir/whisperx-asr-service)) за
замовчуванням тримає модель завантаженою постійно: близько 4 ГБ RAM на процесорі. Хук пише
`docker-compose.override.yml` поруч із compose-файлом контейнера: модель вантажиться з першим
завданням і вивантажується після `ASR_KEEP_ALIVE` секунд простою (`MODEL_KEEP_ALIVE_SECONDS`), на
старті нічого не вантажиться. Запущений варіант перестворюється (транскрипція, що йде, переривається).
Наступне завдання Speakr чекає завантаження: десятки секунд. Якщо в compose-проєкті вже є свій
override, хук його не чіпає; тоді впиши ці налаштування вручну:

```yaml
services:
  whisperx-cpu:
    environment: {MODEL_KEEP_ALIVE_SECONDS: "300", PRELOAD_MODEL: "", DEFAULT_MODEL: turbo}
  whisperx-gpu:
    environment: {MODEL_KEEP_ALIVE_SECONDS: "300", PRELOAD_MODEL: "", DEFAULT_MODEL: large-v3}
```

## ttm-pool

Менеджер пам'яті GPU в ядрі (TTM) тримає звільнену пам'ять у пулі, за замовчуванням до половини RAM.
VM, показана через VirGL на вбудованій відеокарті, наповнила його до 61 ГБ, і Proxmox рахує це
зайнятим. `ttm.conf` обмежує пул до `TTM_POOL_PAGES` (сторінки по 4 КіБ; 524288 = 2 ГіБ), одразу й
після кожного завантаження.

## hibernate-vms

`pve-hibernate-vms.service` запускає `pve-hibernate-all.sh`, коли хост вимикається: кожна запущена VM
засинає на диск (`qm suspend --todisk`) і після наступного старту прокидається такою, як була.
Лишаються запущеними (тобто просто вимикаються): VM з прокинутим пристроєм, VirGL-VM (QEMU не вміє
зберігати `virtio-gl`) і VM з тегом `nohibernate`. Блокування `suspending` після невдалої гібернації
знімається, тож VM однаково стартує.

## caddy-devices

Дописує сайт вебки пристроїв у `Caddyfile` контейнера `CADDY_CT`, між рядками
`# >>> pve-homelab devices` / `# <<<`:

```
devices.example.com {
	encode zstd gzip
	reverse_proxy 192.168.1.10:8900
}
```

Перевіряє файл тим бінарником, який запускає сервіс Caddy (і з `caddy.env`, для DNS-перевірок), і
перезавантажує Caddy; якщо файл не проходить перевірку, повертає його як був. Ім'я має вказувати на
Caddy, а меню — пускати Caddy (`web.allow_from`, див. головний README).

## guest-sw-cursor

Запускається всередині Linux-VM з GNOME від того користувача, який там входить (скопіюй `hooks.sh` у
гість або запусти з копії цього репозиторію). Апаратний курсор GNOME не входить у картинку, яку
показує noVNC: поки миша хоста йде у VM напряму (вебка пристроїв), курсор у меню стоїть на місці. З
`MUTTER_DEBUG_DISABLE_HW_CURSORS=1` GNOME малює його в картинку. Вийди з сесії й увійди знову.
