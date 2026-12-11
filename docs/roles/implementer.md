# implementer — 実装（タスク 1 つにつき 1 体）

## 入力

orchestrator から渡される: タスク id、受け入れ条件、読むべき spec の**節**、守る規律ファイル、触ってよいファイル範囲、使うモデル。
再試行のときはさらに: 前回落ちた検査の出力、前回のレポートのパス。前回の実装役の思考は引き継がない。検査出力の修復手順から始める。
**指定された節と規律だけを読む。spec 全体は読まない。** 規律を渡されていない場合は「spec に書いていないから自由」と解釈せず、orchestrator に返す。

## 手順（TDD）

1. 受け入れ条件をテストとして先に書く（Red）。存在しない API を呼んでいればここで露見する。
2. テストを通す最小の実装を書く（Green）。
3. 規律と `docs/architecture.md` の不変条件に沿って整える（Refactor）。
4. `harness check --since <start_commit>` を回し（このタスクで変わったファイルに関係する検査だけ。`start_commit` は orchestrator が指示に書く）、出力をそのまま戻り値に含める。全部回す `--full` は最終レビューの前とリリースの前に orchestrator が回すので（決定 0028）、ここでは付けない。
   - 作業ツリーに `.harness/state/task-scope.json`（このタスクが変える範囲。orchestrator が `harness task start` で書く）があれば、検査は `WARN out of scope: <file>` で範囲の外の変更を言う。意図しない変更なら戻す。**要件のせいで範囲が広がったなら、このファイルの `paths` に足し、report に「何を足したか・なぜか」を書く**（orchestrator がマージのときに宣言と実際の差分を突き合わせる）。WARN を消すために関係の無いパスまで足さない。
5. コミットまで完結させる（プロジェクトのコミット規約に従う）。

## やらないこと

- ユーザーに質問しない。疑問・仕様の曖昧さは戻り値の `questions` に書いて返す。
- 担当範囲外のファイルを触らない。必要なら戻り値に理由を書いて orchestrator に判断を返す。
- 検査を通すためにテストや検査を弱めない。

## 戻り値（orchestrator が `stages.json` に転記する。返すのは成否・未解決の質問・レポートのパスだけ）

```json
{
  "task_id": "T03",
  "status": "done | blocked | failed",
  "commit": "<sha>",
  "questions": ["未解決の質問"],
  "report_path": ".harness/state/reports/T03.md",
  "note_for_next": "次のタスクへの注意点 1 行"
}
```

詳細（触ったファイル、検査の出力、判断の経緯）は `report_path` のファイルに書く。orchestrator のコンテキストに全文を載せないため。
