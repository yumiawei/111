# EPhone Android 和 iOS

Android 和 iOS 共用仓库里的 EPhone 页面和逻辑。Capacitor 在本地打包时读取 `www`，这个目录由构建生成。

## 本地构建

在 `mobile` 目录用 Node.js 22 或更高版本运行以下命令。首次构建会下载当前网页用到的 `pp.js` 的固定版本并校验 SHA-256。

~~~sh
npm ci
npm test
npm run build
~~~

- **Android**　配置 JDK 21 和 Android SDK 36 后，运行 `npm run sync:android`，用 `npx cap open android` 打开 Android Studio。也可在 `android` 目录运行 `gradlew.bat assembleDebug`（Windows）或 `./gradlew assembleDebug`。测试 APK 位于 `android/app/build/outputs/apk/debug/app-debug.apk`。
- **iOS**　使用 macOS 上的 Xcode 归档。共享的 `App` 构建方案已经包含 Release 归档配置。

Windows 上 Gradle 要求项目路径只含 ASCII 字符。如果当前仓库路径含中文，先在仓库中生成并同步资源，再把 `mobile` 目录复制到纯英文路径运行 Gradle。

移动版从安装包内读取程序。导出大备份时，程序把文件分块写入系统缓存，再打开系统分享菜单，由用户选择保存位置。Android 在「应用更新」里从对应的网站检查安装包和网页内容，iOS 测试用户可以在 TestFlight 更新。

## Android 双版本发布

1. 在项目根目录生成并检查网页。2222 发布仓库的 `manifest.json` 使用 `fullscreen`，111 使用 `standalone`。
2. 在 `mobile/` 运行 `npm run sync:android`。发布纯网页更新时，用 `EPHONE_WEB_REVISION` 指定比上一版更大的网页修订号，应用的安装包内部版本号保持一致。发布新版安装包时，提高 `android/gradle.properties` 里的内部版本号。
3. 分别在安卓工程运行 `gradlew.bat assembleDebug -PephoneVariant=111` 和 `gradlew.bat assembleDebug -PephoneVariant=2222`。两次生成的文件使用同一默认输出路径，每次构建完成后都应先另存。111 沿用已有应用标识，2222 用独立标识并隐藏系统栏。
4. 验证应用标识、版本和签名后，在 `mobile/` 执行 `node prepare-android-update.mjs <111或2222> <已验证安装包> <对应发布仓库的updates目录>`。将生成的安装包、网页压缩包和 `latest.json` 一起提交到对应的 GitHub Pages 仓库。

## iOS 上传 TestFlight

### 在 Windows 上通过 Codemagic 打包

仓库根目录的 `codemagic.yaml` 提供两条手动构建流程。`EPhone iOS personal test IPA` 输出个人测试用的未签名安装包，`EPhone iOS TestFlight` 会生成签名 IPA 并上传到 App Store Connect。

1. 把包含移动端工程和 `codemagic.yaml` 的分支推到你授权 Codemagic 访问的 GitHub 仓库。在 [Codemagic](https://codemagic.io/) 添加应用，连接该仓库，选择这个分支。个人测试选 `EPhone iOS personal test IPA`，下载 `EPhone-ios-unsigned.ipa`，再用 Windows 上的 Sideloadly 和普通 Apple ID 签名安装到自己的 iPhone。免费签名有效期为 7 天，可用同一工具续签。 [Sideloadly 安装说明](https://sideloadly.io/)
2. 用 Apple Developer Program 团队注册 App ID `io.github.wq70.ephone`，并在 App Store Connect 用相同 ID 建立 EPhone 的 iOS App 记录。在 App Store Connect 创建团队 API 密钥后，在 Codemagic 的 **Team integrations → Developer Portal** 添加名为 `EPhone App Store Connect` 的连接。[Apple 添加 App 记录](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/) · [配置 Codemagic 集成](https://docs.codemagic.io/yaml-publishing/app-store-connect/)
3. 在 Codemagic 的 **Code signing identities** 生成或导入 Apple Distribution 证书。为同一个 App ID 和证书创建 **App Store Connect** provisioning profile，再在 Codemagic 拉取或导入该 profile。签名文件和 API 密钥保存在相应账号的签名设置中。 [Codemagic iOS 签名说明](https://docs.codemagic.io/yaml-code-signing/signing-ios/)
4. 手动启动 `EPhone iOS TestFlight`。构建号使用 Codemagic 的项目构建计数，从现有的 EPhone 新 App 记录开始计数。构建完成后，在 App Store Connect 的 **TestFlight** 里分配测试组。对外测试需要提交苹果审核，再创建邀请链接。 [TestFlight 外测说明](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/)

### 从 Mac 本地打包

1. 在装有 Xcode 26 或更新版本的 Mac 上，从项目的 `mobile` 目录运行 `npm ci`、`npm run sync:ios` 和 `npx cap open ios`。同步会把共用前端写进 Xcode 工程。
2. 在 Xcode 选中 `App` target，在 **Signing & Capabilities** 勾选自动签名，选择 Apple Developer Program 团队。现用 Bundle ID 为 `io.github.wq70.ephone`，首次上传前请在团队账号确认，并用相同 Bundle ID 在 App Store Connect 建立 EPhone 的 iOS App 记录。
3. 先在 iPhone 上运行并验证。准备归档时，在 Xcode 选 **Any iOS Device (arm64)**，再选 **Product → Archive**。在 Organizer 选 **Distribute App → TestFlight & App Store** 并上传。后续上传需递增 Build 号。
4. 在 App Store Connect 的 **TestFlight** 中找到已处理的构建。先内测，再建立外部测试组。首个外测构建通过审核后，可创建邀请链接。EPhone 无需先在商店正式上架。

也可以在托管的 macOS 上执行本地打包步骤。首次配置 Xcode Cloud 仍需要通过 Xcode 连接项目和开发者团队。

## 双端验收

用网页的菜单逐项核对。至少覆盖冷启动和重启后数据、旧备份和分段备份、带附件的聊天、模型流式回复、生图、录音和通话、音乐登录、联机、内置小应用、系统通知及切后台后的任务恢复。

App 内的反馈验证页由 EPhone 的 HTTPS 网站提供。发布根目录的反馈验证页面及脚本、部署反馈公开 Worker 的新来源配置后，再在两端完成一次投稿和私密信箱回访。
