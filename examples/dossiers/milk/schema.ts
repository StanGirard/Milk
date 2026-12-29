// Add a column here. Its field appears on the record page in the next draft.
export default {
  tables: {
    dossiers: {
      visibility: "personal",
      columns: {
        titre: "text",
        client: "text",
        statut: "text",
        budget: "number",
        notes: "text",
        piece: "json",
      },
    },
  },
} as const;
