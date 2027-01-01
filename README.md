# mimikopi-chords
和音解析アプリ

曲の再生に合わせて、和音名、ピアノの鍵盤、ギターの押さえ方、和声の働きを表示します。

- `index.html` / `style.css` / `app.js`: 画面と再生の制御
- `engine.js`: 和音の推定（画面に依存しない）
- `sung.js` / `sung-worker.js`: 歌われている音の推定（Basic Pitch を使用。`vendor/README.md` 参照）
- `parts.js`: 光った音を声部に振り分ける（左右の揃い方と高さのつながりを使う）
- `tests/engine.test.js`: 合成した歌声での精度確認（`node tests/engine.test.js`）

ビルドは不要です。`python3 -m http.server` で開けます。
音源ファイルは端末の中だけで処理し、外へ送りません。
YouTubeは公式の埋め込みプレーヤーで再生し、音声のダウンロードや保存はしません。解析結果はブラウザの中にだけ保存します。
