/** Confirm once, then reconcile successful moves even if other entries fail. */
export function createLibraryDeletion({
  collection,
  label,
  validId,
  enqueue,
  getItems,
  setItems,
  notify,
  confirmDelete,
  trashEntry,
}) {
  const name = label.toLowerCase();
  const deletingOne = new Set();

  async function remove(ids, multiple) {
    const selected = [];
    const deletedIds = [];
    const failed = [];
    const warnings = [];
    for (const id of ids) {
      const item = getItems().find((entry) => entry.id === id);
      if (item) selected.push(item);
      else failed.push({ id, message: `The ${name} was not found.` });
    }
    if (!multiple && failed.length) throw new Error(failed[0].message);
    const result = (cancelled) => ({
      deletedIds,
      failed,
      warnings,
      cancelled,
      [collection]: getItems(),
    });
    if (!selected.length) return result(false);
    if (!(await confirmDelete(selected, { multiple }))) return result(true);
    for (const item of selected) {
      try {
        if (getItems().find((entry) => entry.id === item.id) !== item)
          throw new Error(`The ${name} changed during confirmation. Refresh the library.`);
        const outcome = await trashEntry(item);
        if (!outcome?.deleted) throw new Error(`Could not delete the ${name}.`);
        setItems(getItems().filter((entry) => entry.id !== item.id));
        deletedIds.push(item.id);
        if (outcome.warning)
          warnings.push(
            multiple ? `“${item.label || label}”: ${outcome.warning}` : outcome.warning,
          );
      } catch (error) {
        failed.push({ id: item.id, message: error?.message || `Could not delete the ${name}.` });
      }
    }
    if (deletedIds.length) notify();
    if (!multiple && failed.length) throw new Error(failed[0].message);
    return result(false);
  }

  return {
    async deleteMany(ids) {
      if (!Array.isArray(ids) || ids.some((id) => !validId(id)))
        throw new Error(`Select valid ${name} IDs to delete.`);
      return enqueue(() => remove([...new Set(ids)], true));
    },
    async deleteOne(id) {
      if (!validId(id) || deletingOne.has(id)) return { deleted: false };
      deletingOne.add(id);
      try {
        const result = await enqueue(() => remove([id], false));
        if (result.cancelled) return { deleted: false };
        return { deleted: result.deletedIds.length > 0, warning: result.warnings[0] || '' };
      } finally {
        deletingOne.delete(id);
      }
    },
  };
}
