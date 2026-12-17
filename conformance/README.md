# Conformance files

Test files for any recipe validator.

- `valid/` holds recipes a validator must accept. The recipes in [`../examples/`](../examples) must be accepted too.
- `invalid/` holds recipes a validator must reject. `expected.json` lists, for each file, the issue codes (see [`../docs/validator-rules.md`](../docs/validator-rules.md)) that the validator's report must include. A validator may report more issues than listed.
- `invalid/not-json.json` and `invalid/duplicate-key.json` are deliberately not strictly valid JSON documents for this format; read them as bytes.

The reference validator in [housewarm-recipes-mcp](https://github.com/janustsen/housewarm-recipes-mcp) runs this set in its tests. All names in the files are made up (`com.example.*`).
