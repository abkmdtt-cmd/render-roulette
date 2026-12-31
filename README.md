# ロシアンルーレット オンライン対戦（Render版）

宇宙喫茶のロシアンルーレットを、友達とオンライン対戦できる形にしたものです。
部屋を作ると6文字の部屋コードが出るので、相手にURLとコードを伝えれば対戦できます。
ルール・見た目・BGM・効果音は元のスペース版と同じです。

## Renderへの置き方（無料）

Renderは「GitHubのリポジトリ（置き場所）」から読み込んで公開する仕組みなので、
先にGitHubへこのフォルダの中身を上げる必要があります。

### 1. GitHubにリポジトリを作って上げる

1. GitHubのアカウントを作る（持っていなければ）: https://github.com/signup
2. 右上の「+」→「New repository」で新しいリポジトリを作る
   - Repository name: `render-roulette`（好きな名前でOK）
   - Public / Private どちらでもOK（PrivateでもRenderと連携できます）
   - 「Add a README file」などは付けなくてOK
3. 作ったリポジトリの画面で「uploading an existing file」を押し、
   このフォルダの中身（`package.json`、`client`、`server`、`render.yaml` など）を
   全部ドラッグ＆ドロップして「Commit changes」
   - zipのままではなく、展開した中身を上げること
   - `node_modules` フォルダは上げない（無くて大丈夫）

### 2. Renderで公開する

1. Renderのダッシュボードで「Deploy a Web Service」を押す
2. GitHubと連携して、さっきのリポジトリを選ぶ
   （または「Public Git repository」にリポジトリのURLを貼る。Publicの場合のみ）
3. 設定はこうする:
   - Name: 好きな名前（URLの一部になります）
   - Branch: `main`
   - Runtime: `Node`
   - Build Command: `npm install && npm run build`
   - Start Command: `npm start`
   - Instance Type: **Free**
4. 「Deploy Web Service」を押して、数分待つ
5. 出てきた `https://〜.onrender.com` のURLを開いて、部屋が作れれば完成。
   そのURLと部屋コードを友達に送れば対戦できます。

※ `render.yaml` が入っているので、Renderの「Blueprints」から
リポジトリを選ぶ形でも同じ設定で公開できます。

## 注意（無料プランの仕様）

- 無料プランは、15分くらい誰もアクセスしないとサーバーが眠ります。
  次に開いたとき、起きるまで1分くらいかかることがあります。
- 部屋のデータはサーバーのメモリの中だけにあります。
  サーバーが眠ったり再起動したりすると、対戦中の部屋は消えます。
  遊ぶ直前に部屋を作る形がおすすめです。
- カード登録は不要です。無料枠を超えて課金されることはありません
  （超えた分は止まるだけです）。

## ローカルで動かす場合

```sh
npm install
npm run build
npm start        # http://localhost:3000
```

ポートは環境変数 `PORT` で変えられます（Renderが自動で渡します）。
