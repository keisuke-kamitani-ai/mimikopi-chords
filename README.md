# mimikopi-chords
和音解析アプリ

曲の再生に合わせて、和音名、ピアノの鍵盤、ギターの押さえ方、和声の働きを表示します。

- `index.html` / `style.css` / `app.js`: 画面と再生の制御
- `engine.js`: 和音の推定（画面に依存しない）
- `sung.js` / `sung-worker.js`: 歌われている音の推定（Basic Pitch を使用。`vendor/README.md` 参照）
- `parts.js`: 光った音を声部に振り分ける（左右の揃い方と高さのつながりを使う）
- `align.js` / `align-worker.js`: 端末に入れた楽譜データと音源の時間を合わせ、合えば推定の代わりに使う
- `tests/align.test.js`: 楽譜と音源の照合の確認（`node tests/align.test.js`）
- `tests/engine.test.js`: 合成した歌声での精度確認（`node tests/engine.test.js`）

ビルドは不要です。`python3 -m http.server` で開けます。
音源ファイルは端末の中だけで処理し、外へ送りません。
解析結果、音源ファイル（新しい順に10曲）、楽譜データはブラウザの中にだけ保存します。

楽譜データ（JSON）は利用者が自分で用意するもので、このリポジトリには含めません。形式は `tests/align.test.js` の例を参照してください。時刻の単位は拍です。
