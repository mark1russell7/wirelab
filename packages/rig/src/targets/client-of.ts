/**
 * The search of one client in a table of clients.
 */

/**
 * This function gives the row of the package `name` in the table `rows`. A name that is not in the table is an error of
 * the caller, so the function throws.
 */
export function clientOf<Row extends { readonly package: string }>(rows: readonly Row[], name: string): Row {
  const row = rows.find((one) => one.package === name);
  if (row === undefined) throw new Error(`The table of the clients has no client "${name}".`);
  return row;
}
