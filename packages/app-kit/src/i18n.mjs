// Keep stable error codes and translated descriptions together. Diagnostics from
// project scripts never supply translation keys or run through these templates.
const languages = ['en', 'zh', 'ja', 'es'];
const strings = {
    generate: ['Generated project files', '已生成项目文件', 'プロジェクトファイルを生成しました', 'Archivos generados'],
    typecheck: ['Checked all TypeScript targets', '所有编译目标已通过类型检查', 'すべての型チェックが完了しました', 'Tipos comprobados en todos los entornos'],
    INVALID_PROJECT: [
        'Check dory.config.json and the v2 manifest.',
        '请检查 dory.config.json 与新版清单。',
        'dory.config.json と v2 マニフェストを確認してください。',
        'Comprueba dory.config.json y el manifiesto v2.',
    ],
    UNSUPPORTED_BACKEND_LANGUAGE: ['Use --language typescript.', '请使用 --language typescript。', '--language typescript を指定してください。', 'Usa --language typescript.'],
    usage: ['Usage', '用法', '使い方', 'Uso'],
    options: [
        'Add --locale en|zh|ja|es to select a language or --json for machine output.',
        '使用 --locale en|zh|ja|es 选择语言，使用 --json 输出机器可读结果。',
        '--locale en|zh|ja|es で言語を選択し、--json で機械可読形式にできます。',
        'Usa --locale en|zh|ja|es para elegir el idioma y --json para obtener una salida estructurada.',
    ],
    backendReady: [
        'Backend contracts and handlers verified',
        '已验证后端契约和处理函数',
        'バックエンドの契約とハンドラーを検証しました',
        'Contratos y funciones del backend verificados',
    ],
    backendAdded: [
        'Added backend/src/index.ts and shared/contract.ts. Call echo with dory.backend.invoke.',
        '已添加 backend/src/index.ts 和 shared/contract.ts。使用 dory.backend.invoke 调用 echo。',
        'backend/src/index.ts と shared/contract.ts を追加しました。dory.backend.invoke で echo を呼び出せます。',
        'Se añadieron backend/src/index.ts y shared/contract.ts. Llama a echo con dory.backend.invoke.',
    ],
    BACKEND_EXISTS: [
        'A backend or shared contract already exists. Existing code was preserved.',
        '已有后端或共享契约，原文件已保留。',
        '既存のバックエンドまたは共有契約はそのまま保持しました。',
        'Ya existe el backend o el contrato. Se conservaron los archivos.',
    ],
    INSTALL_FAILED: [
        'Could not install dependencies. Run npm install.',
        '依赖安装失败。请运行 npm install。',
        '依存関係をインストールできません。npm install を実行してください。',
        'No se pudieron instalar dependencias. Ejecuta npm install.',
    ],
    BACKEND_BUILD_FAILED: [
        'Check backend/src/index.ts, shared/contract.ts and the declared methods.',
        '请检查 backend/src/index.ts、shared/contract.ts 和方法声明。',
        'backend/src/index.ts と shared/contract.ts と宣言したメソッドを確認してください。',
        'Comprueba backend/src/index.ts, shared/contract.ts y los métodos declarados.',
    ],
    PRIVATE_IMPORT: [
        'Keep backend code, driver code and secrets out of frontend assets.',
        '前端资源不能包含后端、驱动代码或凭据。',
        'フロントエンドにバックエンド、ドライバー、認証情報を含めないでください。',
        'No incluyas el backend, controladores ni secretos en el frontend.',
    ],
    BACKEND_IMPORT: [
        'Only static imports of bundleable JavaScript are allowed in the backend.',
        '后端仅支持静态导入可打包的 JavaScript。',
        'バックエンドではバンドル可能な JavaScript の静的インポートのみ使用できます。',
        'El backend solo admite importaciones estáticas de JavaScript empaquetable.',
    ],
    LOCKFILE_MISSING: [
        'Update the dependency lockfile before packaging. Run npm install.',
        '打包前请运行 npm install 更新依赖锁文件。',
        'パッケージ前に npm install でロックファイルを更新してください。',
        'Actualiza el archivo de bloqueo con npm install antes de empaquetar.',
    ],
    docs: ['Local documentation', '本地文档', 'ローカルドキュメント', 'Documentación local'],
    docsHint: [
        'Run dory-app docs <id> to open a topic.',
        '运行 dory-app docs <id> 查看主题。',
        'dory-app docs <id> で項目を開きます。',
        'Ejecuta dory-app docs <id> para abrir un tema.',
    ],
    noResults: ['No matching topics.', '没有匹配的主题。', '該当する項目がありません。', 'No hay temas coincidentes.'],
    project: ['Project', '项目', 'プロジェクト', 'Proyecto'],
    entries: ['Project entries', '项目入口', 'プロジェクトのエントリー', 'Puntos de entrada del proyecto'],
    fixtures: ['Sample directory', '样例目录', 'サンプルディレクトリ', 'Directorio de muestras'],
    noFixtures: [
        'Missing. Create fixtures before preview.',
        '未找到，请在预览前创建样例数据。',
        '見つかりません。プレビューの前にサンプルデータを作成してください。',
        'Falta. Crea datos de muestra antes de la vista previa.',
    ],
    socket: ['Private socket directory', '专用套接字目录', 'ソケットの専用ディレクトリ', 'Directorio privado de sockets'],
    desktop: ['Desktop installation', '桌面应用安装位置', 'デスクトップアプリのインストール先', 'Instalación de escritorio'],
    noDesktop: [
        'Desktop installation not found. Install Dory or use npm run preview.',
        '未找到桌面应用。请安装 Dory 或运行 npm run preview。',
        'デスクトップアプリがありません。Dory をインストールするか npm run preview を使ってください。',
        'No se encontró la aplicación de escritorio. Instala Dory o usa npm run preview.',
    ],
    browser: ['Browser preview (sample data only)', '浏览器预览（仅样例数据）', 'ブラウザープレビュー（サンプルデータのみ）', 'Vista previa en el navegador (solo muestras)'],
    open: ['Open this URL in a browser', '请在浏览器中打开', 'ブラウザーで開いてください', 'Abre esta URL en el navegador'],
    hot: ['Hot update', '热更新', 'ホットアップデート', 'Actualización en caliente'],
    reload: ['Reload', '重新加载', '再読み込み', 'Recargar'],
    compiling: ['Building', '正在构建', 'ビルド中', 'Compilando'],
    driverOnly: ['Explorer driver', 'Explorer 驱动', 'Explorer ドライバー', 'Controlador de Explorer'],
    vite: ['Vite development assets', 'Vite 开发资源', 'Vite 開発用アセット', 'Recursos de desarrollo de Vite'],
    pairing: ['Waiting for approval in Dory', '正在等待 Dory 授权', 'Dory での承認を待っています', 'Esperando autorización en Dory'],
    connected: ['Dory Desktop connected', '已连接 Dory Desktop', 'Dory Desktop に接続しました', 'Conexión con Dory Desktop establecida'],
    fallback: [
        'Dory unavailable. Opening browser preview with sample data.',
        'Dory 不可用，正在打开浏览器样例预览。',
        'Dory が利用できないため、ブラウザーでサンプルデータを開きます。',
        'Dory no está disponible. Se abrirá la vista previa con datos de muestra.',
    ],
    shortcuts: [
        'Hot reload enabled. [r] Reload  [b] Browser preview  [d] Diagnose  [q] Stop',
        '已启用热更新。[r] 重新加载  [b] 浏览器预览  [d] 诊断  [q] 停止',
        'ホットリロード有効。[r] 再読み込み  [b] ブラウザープレビュー  [d] 診断  [q] 停止',
        'Recarga automática activa. [r] Recargar  [b] Vista previa  [d] Diagnóstico  [q] Detener',
    ],
    driver: [
        'The project driver runs with your local OS permissions. Only use trusted projects.',
        '驱动使用当前用户的系统权限运行，请仅打开可信项目。',
        'ドライバーは現在のユーザー権限で実行されます。信頼できるプロジェクトだけを使ってください。',
        'El controlador usa tus permisos del sistema. Utiliza solo proyectos de confianza.',
    ],
    driverRestart: ['Restarting driver', '正在重启驱动', 'ドライバーを再起動中', 'Reiniciando el controlador'],
    check: ['Manifest, workspace and types', '清单、工作空间和类型', 'マニフェスト、ワークスペース、型', 'Manifiesto, espacio de trabajo y tipos'],
    handshake: ['Driver handshake', '驱动握手', 'ドライバーのハンドシェイク', 'Negociación con el controlador'],
    build: ['Built', '构建完成', 'ビルド完了', 'Compilación terminada'],
    package: [
        'Unsigned packages and catalog draft for review',
        '已生成待审核的未签名包和应用目录草稿',
        '審査用の未署名パッケージとカタログ案を作成しました',
        'Paquetes sin firmar y borrador del catálogo para revisión',
    ],
    INVALID_ARGUMENTS: [
        'Invalid arguments. Run dory-app --help.',
        '参数无效，请运行 dory-app --help。',
        '引数が無効です。dory-app --help を実行してください。',
        'Argumentos no válidos. Ejecuta dory-app --help.',
    ],
    INVALID_LOCALE: [
        'Choose --locale en, zh, ja or es.',
        '请使用 --locale en、zh、ja 或 es。',
        '--locale に en、zh、ja、es のいずれかを指定してください。',
        'Elige --locale en, zh, ja o es.',
    ],
    UNSUPPORTED_NODE: [
        'Dory App Kit requires Node.js 24 or newer.',
        'Dory App Kit 需要 Node.js 24 或更高版本。',
        'Dory App Kit には Node.js 24 以降が必要です。',
        'Dory App Kit requiere Node.js 24 o posterior.',
    ],
    DOCS_UNAVAILABLE: [
        'Local documentation is missing or damaged. Reinstall the kit.',
        '本地文档缺失或损坏，请重新安装开发包。',
        'ローカルドキュメントを読めません。キットを再インストールしてください。',
        'La documentación local falta o está dañada. Reinstala el kit.',
    ],
    UNKNOWN_TOPIC: [
        'Unknown topic. Run dory-app docs to list available IDs.',
        '未知主题。运行 dory-app docs 查看可用 ID。',
        '項目がありません。dory-app docs で ID 一覧を確認してください。',
        'Tema desconocido. Ejecuta dory-app docs para ver los identificadores.',
    ],
    MANIFEST_MISSING: [
        'Run this command in a project with dory.manifest.json.',
        '请在包含 dory.manifest.json 的项目目录中运行。',
        'dory.manifest.json があるプロジェクト内で実行してください。',
        'Ejecuta el comando en un proyecto que contenga dory.manifest.json.',
    ],
    INVALID_MANIFEST: [
        'Check dory.manifest.json against the App API schema.',
        '请对照 App API 规范检查 dory.manifest.json。',
        'App API スキーマに従って dory.manifest.json を確認してください。',
        'Verifica dory.manifest.json con el esquema de App API.',
    ],
    INVALID_DIRECTORY: [
        '--directory is only available for data source apps in Desktop.',
        '--directory 仅适用于 Desktop 中的数据源型 App。',
        '--directory は Desktop のデータソース型 App 専用です。',
        '--directory solo está disponible para aplicaciones de fuente de datos en Desktop.',
    ],
    MISSING_FILES: [
        'Check the project files and install dependencies.',
        '请检查项目文件并安装依赖。',
        'ファイルを確認し、依存関係をインストールしてください。',
        'Revisa los archivos del proyecto e instala las dependencias.',
    ],
    DESKTOP_UNSUPPORTED: [
        'Desktop debugging requires macOS Apple Silicon. Try npm run preview.',
        '桌面调试需要 Apple 芯片的 Mac。可运行 npm run preview。',
        'Desktop デバッグには Apple シリコン搭載の Mac が必要です。npm run preview をお試しください。',
        'La depuración en Desktop requiere macOS con Apple Silicon. Prueba npm run preview.',
    ],
    DESKTOP_UNAVAILABLE: [
        'Could not open Dory. Run npm run doctor or npm run preview.',
        '无法打开 Dory。请运行 npm run doctor 或 npm run preview。',
        'Dory を開けません。npm run doctor または npm run preview を実行してください。',
        'No se pudo abrir Dory. Ejecuta npm run doctor o npm run preview.',
    ],
    SOCKET_PERMISSIONS: [
        'Unsafe Dory socket directory permissions.',
        'Dory 套接字目录权限不安全。',
        'Dory のソケットディレクトリの権限が安全ではありません。',
        'Los permisos del directorio de sockets de Dory no son seguros.',
    ],
    INVALID_SCHEME: ['Invalid Desktop scheme.', '桌面应用链接协议无效。', 'Desktop スキームが無効です。', 'Esquema de Desktop no válido.'],
    DRIVER_EXITED: [
        'Driver exited. Restart the driver or save a change to retry.',
        '驱动已退出。请重启驱动或保存修改后重试。',
        'ドライバーが終了しました。再起動するか変更を保存してください。',
        'El controlador se cerró. Reinícialo o guarda un cambio para reintentar.',
    ],
    MISSING_PAGE: ['Missing exported page', '缺少导出页面', 'エクスポートされたページがありません', 'Falta una página exportada'],
    DEV_BUNDLE_SIZE: [
        'Development bundle exceeds 64 MiB. Reduce public assets.',
        '开发包超过 64 MiB，请缩减静态资源。',
        '開発バンドルが 64 MiB を超えています。静的ファイルを減らしてください。',
        'El paquete de desarrollo supera los 64 MiB. Reduce los recursos estáticos.',
    ],
    BUILD_FAILED: [
        'Build failed. Fix the reported error and retry.',
        '构建失败。请修复错误后重试。',
        'ビルドに失敗しました。エラーを修正して再実行してください。',
        'Error de compilación. Corrige el problema y vuelve a intentarlo.',
    ],
    COMMAND_FAILED: [
        'The command failed. Check the project with dory-app doctor.',
        '命令失败。请运行 dory-app doctor 检查项目。',
        'コマンドが失敗しました。dory-app doctor で確認してください。',
        'El comando falló. Revisa el proyecto con dory-app doctor.',
    ],
    TYPECHECK_FAILED: [
        'Type checking failed. Run npm run typecheck for diagnostics.',
        '类型检查失败。请运行 npm run typecheck 查看详情。',
        '型チェックに失敗しました。npm run typecheck で確認してください。',
        'Falló la comprobación de tipos. Ejecuta npm run typecheck para más detalles.',
    ],
    INVALID_FILE: ['Expected a non-empty regular file', '需要非空的常规文件', '空でない通常ファイルが必要です', 'Se esperaba un archivo normal no vacío'],
    DRIVER_FEATURES: ['Driver handshake missing', '驱动握手缺少', 'ハンドシェイクで不足しています', 'Falta en la negociación del controlador'],
    MANIFEST_SIZE: [
        'Manifest exceeds the 64 KiB host limit.',
        '清单超过宿主允许的 64 KiB。',
        'マニフェストが上限の 64 KiB を超えています。',
        'El manifiesto supera los 64 KiB permitidos.',
    ],
    INVALID_ICON: [
        'assets/icon.png must be a static PNG no larger than 256 × 256 and 32 KiB.',
        'assets/icon.png 须为不超过 256 × 256 且不超过 32 KiB 的静态 PNG。',
        'assets/icon.png は 256 × 256 以下、32 KiB 以下の静止 PNG にしてください。',
        'assets/icon.png debe ser un PNG estático de hasta 256 × 256 y 32 KiB.',
    ],
    RESERVED_DRIVER: [
        'This driver ID is reserved by Dory.',
        '此驱动 ID 由 Dory 保留。',
        'このドライバー ID は Dory の予約語です。',
        'Dory reserva este identificador de controlador.',
    ],
    MISSING_CAPABILITIES: ['Missing capabilities for view', '视图缺少所需能力', 'ビューに必要な機能が不足しています', 'Faltan capacidades para la vista'],
    LINK_IN_EXPORT: ['Symlink in static export', '静态导出中含有符号链接', '静的エクスポートにシンボリックリンクがあります', 'Hay un enlace simbólico en la exportación estática'],
    UNSAFE_LINK: ['Unexpected link or non-regular file', '链接或文件类型无效', 'リンクまたは通常ファイル以外が見つかりました', 'Enlace o archivo no permitido'],
    INVALID_OUTPUT: ['Invalid build output', '构建输出无效', 'ビルド出力が無効です', 'Salida de compilación no válida'],
    ASSET_PATH: [
        'Incorrect asset base. Check DORY_APP_BASE_PATH.',
        '资源路径错误。请检查 DORY_APP_BASE_PATH。',
        'アセットのパスが不正です。DORY_APP_BASE_PATH を確認してください。',
        'Ruta base de recursos incorrecta. Revisa DORY_APP_BASE_PATH.',
    ],
    INVALID_TARGET: [
        'Choose --target desktop or web. Only package accepts all.',
        '请选择 --target desktop 或 web。仅 package 接受 all。',
        '--target desktop または web を指定してください。all は package のみです。',
        'Elige --target desktop o web. Solo package admite all.',
    ],
    UNSUPPORTED_RUNNER: [
        'Build data sources on their target runner (macOS arm64 or Linux x64/arm64).',
        '请在目标平台构建数据源（macOS arm64 或 Linux x64/arm64）。',
        '対象の環境でデータソースをビルドしてください（macOS arm64 または Linux x64/arm64）。',
        'Compila las fuentes de datos en la plataforma de destino (macOS arm64 o Linux x64/arm64).',
    ],
    SENSITIVE_CONTENT: ['Private key or development runtime in', '发现私钥或开发运行时代码', '秘密鍵または開発用ランタイムがあります', 'Clave privada o código de desarrollo en'],
    INVALID_ENTRY: ['Invalid or sensitive archive entry', '压缩包内存在非法或敏感文件', '無効なファイルまたは機密ファイルがあります', 'Archivo no válido o sensible en el paquete'],
    ENTRY_COUNT: ['Package exceeds 25,000 entries.', '包内文件条目超过 25,000 个。', 'パッケージの項目数が 25,000 を超えています。', 'El paquete supera las 25.000 entradas.'],
    EXPANDED_SIZE: [
        'App Center expanded size limit exceeded at',
        '超出 App Center 解压大小限制',
        '展開後のサイズが App Center の上限を超えています',
        'Se supera el tamaño descomprimido permitido por App Center',
    ],
    ARCHIVE_SIZE: ['Compressed package exceeds 256 MiB.', '压缩包超过 256 MiB。', '圧縮パッケージが 256 MiB を超えています。', 'El paquete comprimido supera los 256 MiB.'],
};

export function language(value) {
    const code = value?.toLowerCase().split(/[-_.@]/)[0];
    return languages.includes(code) ? code : undefined;
}

export const systemLanguage = () =>
    language(process.env.DORY_APP_LOCALE) ?? language(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale) ?? 'en';

export function text(locale, key) {
    return strings[key][languages.indexOf(locale)];
}

export class KitError extends Error {
    constructor(code, detail, cause) {
        super([text('en', code), detail].filter(Boolean).join(' '), { cause });
        this.code = code;
        this.detail = detail;
    }
}

export function issue(code, detail, cause) {
    return new KitError(code, detail, cause);
}
