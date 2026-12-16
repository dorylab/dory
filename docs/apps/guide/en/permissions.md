# Permissions

Check `context.capabilities` on every session. Declare `schema.read` to list views, `data.read` to query and `data.aggregate` for counts. Hide controls for missing grants and handle a rejected request after access changes.

`views.manage` requires connection editing rights. `workspace.openSqlConsole` also needs SQL access. Data sources negotiate capabilities and method names during `hello`. Never embed credentials.

See also · [api.app](api.app.md) · [api.views](api.views.md) · [api.workspace](api.workspace.md)
