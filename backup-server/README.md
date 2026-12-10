# EPhone 自建云备份部署包

这套部署包把 EPhone 的备份存到你自己的服务器硬盘。EPhone 直接连接你填的备份地址。服务器按照完整的备份文件保存，其他设备可以通过同一个地址和密码下载恢复。

## 用普通云服务器安装

### 1. 准备服务器和域名

需要一台能安装软件的 Linux 云服务器、一份服务器管理权限，以及一个你能设置的域名。Linux 是云服务器常用的操作系统，域名是手机和电脑用来连接服务器的网址名。费用由你的服务器和域名供应商收取。

在域名供应商的网站上，把备份专用域名（例如 `backup.example.com`）指向云服务器的公网地址。允许外部连接服务器的 80 和 443 端口，让 Caddy 能申请证书并提供加密访问。Caddy 是部署包里的网页入口程序，会自动申请和续期加密证书。如果服务器上已有程序占用这两个端口，沿用服务器上的加密入口，把这个备份服务转接进去，见下方「已有加密入口」。

### 2. 上传部署包并填写设置

在云厂商控制台打开服务器的命令窗口。安装 Docker 和 Docker Compose。Docker 用来运行打包好的程序，Compose 负责一起启动备份服务和 Caddy。按服务器系统选择 [Docker 官方安装说明](https://docs.docker.com/engine/install/) 和 [Compose 安装说明](https://docs.docker.com/compose/install/linux/)。

将部署包上传到服务器，解压后进入含有 `compose.yaml` 的目录。复制设置文件，再生成一串随机密码。

```sh
cp .env.example .env
chmod 600 .env
docker run --rm node:24-alpine node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

用文本编辑器打开 `.env`，填好下面三项。

- `EPHONE_BACKUP_DOMAIN` 填备份专用域名，例如 `backup.example.com`，只填域名。
- `EPHONE_BACKUP_ORIGINS` 填你实际打开 EPhone 的网页来源，例如 `https://ephone.example.com`。从 EPhone 网页地址中保留开头的 `https://` 和域名（若有端口，一并保留），去掉后面的页面路径和末尾斜杠。若允许多个 EPhone 网页访问，用英文逗号隔开。
- `EPHONE_BACKUP_TOKEN` 填上一步生成的访问密码。保存在自己能找到的地方。知道这串密码的人可以上传和下载备份。

### 3. 启动并从 EPhone 检查

在服务器上运行下面两行。第二行应显示 `backup` 和 `caddy` 都在运行。

```sh
docker compose up -d --build
docker compose ps
```

在手机或电脑上打开新版 EPhone 网页，进入「API设置」，打开「自建云备份」开关。如果设置页分了标签，先点「服务」。在「服务器地址」填 `https://backup.example.com`（换成自己的地址），在「访问密码」粘贴刚才生成的密码，点「保存并测试连接」。看到「连接成功」后点「上传备份」，直到出现上次备份成功的时间。要定时备份，可以填分钟数并重新保存。关闭开关会收起设置并暂停定时上传，已保存的连接信息会保留。关掉 EPhone 网页后，已上传的文件也会留在服务器上。

换设备后，在 EPhone 填同一个备份地址和访问密码，点「恢复备份」，选日期，再按原有的导入界面确认。备份含私人资料，存到服务器上的是普通备份文件，请保持服务器和存储目录私有。

## 已有加密入口

如果你的服务器已经在用 Nginx、Caddy 等程序处理加密网址，可以单独运行 `server.mjs`。需要服务器上安装 Node.js 22 或以上。Node.js 是运行备份服务的程序。设置 `EPHONE_BACKUP_ORIGINS` 和 `EPHONE_BACKUP_TOKEN` 后运行 `node server.mjs`。服务默认只监听服务器本机的 `127.0.0.1:8788`。在已有的加密入口里，把备份专用网址转接到这个地址，并配置服务开机启动。默认数据目录是启动位置下的 `data`，也可以用 `EPHONE_BACKUP_DIR` 指定。

## 存储和排查

- 默认一份备份最多约 2 GB，可在 `.env` 用 `EPHONE_BACKUP_MAX_BYTES` 按字节调整。上传期间临时文件和合成文件都要占硬盘空间，预留的空间应大于单份备份的两倍。恢复大备份时，浏览器也要有足够的可用内存。
- Docker 部署时，完整文件存放在 `backup-data` 数据卷的 `completed` 目录。数据卷是 Docker 持久保存文件的地方，更新程序时请保留它。服务会清理超过一天的未完成上传，完整备份由服务器管理员按需要管理。
- 连接失败时，先检查备份网址的加密证书是否正常，再核对 `.env` 中允许访问的网页来源，以及 EPhone 里填写的密码。可以在服务器上用 `docker compose logs backup caddy` 查看两项服务的日志。
- 更换访问密码后，重启备份服务，并在各设备的 EPhone 中重新保存。连接设置只保存在当前设备的 EPhone 中，不随备份上传。
