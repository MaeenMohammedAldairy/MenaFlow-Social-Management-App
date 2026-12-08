import assert from "node:assert/strict";
import { test } from "node:test";
import { missingSnapshotColumns } from "./schema-migration-parity.mjs";

test("detects missing tables and columns while allowing extra legacy columns", () => {
  const snapshot = { tables: {
    "public.example": { name: "example", schema: "", columns: { id: { name: "id" }, newField: { name: "new_field" } } },
    "public.absent": { name: "absent", schema: "public", columns: { id: { name: "id" } } },
  } };
  assert.deepEqual(missingSnapshotColumns(snapshot, [
    { table_name: "example", column_name: "id" },
    { table_name: "example", column_name: "legacy" },
  ]), ["absent.id", "example.new_field"]);
  assert.deepEqual(missingSnapshotColumns(snapshot, [
    { table_name: "example", column_name: "id" },
    { table_name: "example", column_name: "new_field" },
    { table_name: "absent", column_name: "id" },
  ]), []);
});
