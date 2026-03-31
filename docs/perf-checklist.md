# Spreadsheet Pane Editor Perf Checklist

## Goal

`Spreadsheet-Pane-Editor` の refactor 後に、性能退行と主要挙動の退行を手動で見つけやすくする。

## Preconditions

- Chrome の拡張機能一覧から最新の `dist/` を読み込む。
- Google Sheets の任意のシートを開く。
- DevTools Console は空の状態から確認する。

## Core Flow

1. シートを開いた直後に Console に `sp-editor` 系ログが出ないことを確認する。
2. セルをクリックして pane が開くことを確認する。
3. pane の初期値が現在セルの内容と一致することを確認する。
4. pane 内で複数行を編集し、`Cmd+Enter` または `Ctrl+Enter` で保存できることを確認する。
5. 保存後に pane が閉じ、シート側へ操作を戻せることを確認する。

## Keyboard Flow

1. pane が閉じている状態で `Enter` を押し、pane を開けることを確認する。
2. pane が閉じている状態で `F2` を押し、pane を開けることを確認する。
3. pane が開いている状態で、シート側にフォーカスがあるとき `Enter` を押して pane にフォーカスを戻せることを確認する。
4. pane が開いている状態で、シート側にフォーカスがあるとき `F2` を押して pane にフォーカスを戻せることを確認する。
5. pane 内で `Escape` を押したときに編集を破棄して閉じられることを確認する。
6. pane 内でテキスト選択後に `Cmd/Ctrl+C`、`Cmd/Ctrl+X`、`Cmd/Ctrl+V` が Google Sheets 側に奪われず動作することを確認する。

## IME Flow

1. pane 内で日本語 IME を有効化する。
2. 変換中に `Cmd+Enter` または `Ctrl+Enter` を押しても確定されないことを確認する。
3. 変換確定後は同じショートカットで保存できることを確認する。

## Perf Observations

- シート表示直後に対象外ページ向けの初期化が走っていないこと。
- pane open 時に明らかな引っかかりや連続再描画がないこと。
- save / close 後にフォーカス復帰が不自然に揺れないこと。
- 連続でセルを切り替えても体感遅延が増えないこと。

## Regression Notes

- click で pane が開く。
- `Enter` はシート側から pane を開くトリガーとして機能する。
- `Cmd/Ctrl+Enter` は pane 内で保存として機能する。
- `Escape` は pane 内でキャンセル、pane 外ではシート操作への復帰として機能する。

## Future Unit Test Candidates

- 値の正規化処理。
- bounded retry の delay シーケンス。
- selector 解決後の candidate 優先順位。
