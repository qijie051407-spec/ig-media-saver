# Media Saver (IG / VK)

**2.4.7** · Instagram grid download buttons now sit below likes and comments. Downloads stop when the selected media cannot be verified.

**2.4.7** · Instagram 网格下载按钮已下移，避开点赞和评论。无法确认所选媒体时会停止下载。

## ⬇️ Download / 下载

**[⬇️ Click here to download (ZIP) / 点这里下载插件包](https://github.com/qijie051407-spec/ig-media-saver/archive/refs/heads/main.zip)**

No GitHub account needed. / 不用注册 GitHub，点开直接下载。

One-click download for Instagram posts, **Reels (short videos)**,
**carousels (all images/videos in the set)** and Stories, plus **VK clips
and videos** — in the highest available quality, originals untouched.

给 Instagram 帖子、**短视频（Reels）**、**轮播图（整套全部下载）**、
快拍，以及 **VK 短视频**加一键下载按钮，最高画质。

## Features

- Download buttons on Instagram posts, Reels grid thumbnails, Stories and VK clips
- Save an entire carousel in one click, up to 20 files per batch
- Instagram requires one identifiable post, Reel or Story. If the selection is ambiguous or verification fails, open the individual item and retry.
- VK checks the owner and video ID before choosing an allowed media URL. If it cannot verify the clip, the download stops.
- Highest available resolution via Instagram's own web API
- Keyboard shortcut: Ctrl+Shift+D (Cmd+Shift+D on Mac)
- Files named `ig_<username>_<post>_<n>.jpg/mp4`, `vk_clip<owner>_<id>.mp4` or `vk_video<owner>_<id>.mp4`
- No data collection, no accounts, runs locally in your browser

## Install (developer mode, free)

1. [Download the ZIP](https://github.com/qijie051407-spec/ig-media-saver/archive/refs/heads/main.zip) and unzip it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder
   (the one containing `manifest.json`).
5. Open Instagram or VK and refresh the page — download buttons appear.

To update: unzip the new version over the old folder, then click the
reload (↻) button on `chrome://extensions` and refresh the page.

## 中文安装说明

1. [点这里下载 ZIP](https://github.com/qijie051407-spec/ig-media-saver/archive/refs/heads/main.zip)，解压。
2. Chrome 地址栏输入 `chrome://extensions` 回车。
3. 打开右上角「开发者模式」开关。
4. 点「加载已解压的扩展程序」，选择解压出来的文件夹
   （里面有 `manifest.json` 的那个）。
5. 打开 Instagram 或 VK 刷新页面，就有下载按钮了。

更新：把新版解压覆盖旧文件夹，再到 `chrome://extensions` 点 ↻ 刷新，
然后刷新网页。

Instagram 个人主页的帖子和 Reels 栏都可以点击封面中下方的下载按钮。轮播图支持整组下载，每批最多 20 个文件。快拍按钮在右上角。

VK 可以点击卡片上的下载按钮，也可以打开短视频后点右下角的彩色圆钮。插件会核对发布者和视频编号，无法确认时会停止下载。

快捷键 Ctrl+Shift+D 下载当前帖子。

Instagram 只下载能确认编号的单条帖子、Reel 或快拍。若同屏有多篇帖子，请点击目标卡片的按钮，或先打开单条内容再使用快捷键。无法确认编号或查询失败时会提示并停止。超过 20 个文件的请求会整批拒绝。

## Note

For personal use. Respect creators' rights and the platforms' terms when
reposting downloaded content.

## License

MIT
