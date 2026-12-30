// The launcher is also shipped as a standalone npm package with zero dependencies.
const languages = ['en', 'zh', 'ja', 'es'];
const strings = {
    name: ['Project name', '项目名称', 'プロジェクト名', 'Nombre del proyecto'],
    connection: [
        'Connection App    Add a tool to an existing connection',
        '连接型 App    为现有连接添加工具',
        '接続型 App    既存の接続にツールを追加',
        'App de conexión    Añade una herramienta a una conexión existente',
    ],
    datasource: [
        'Data Source App   Supply a driver and workspace',
        '数据源型 App  提供驱动和工作空间',
        'データソース型 App    ドライバーとワークスペースを提供',
        'App de fuente de datos    Proporciona un controlador y un espacio de trabajo',
    ],
    remoteDriver: ['Remote driver · Explorer', '远程驱动 · Explorer', 'リモートドライバー · Explorer', 'Controlador remoto · Explorer'],
    directoryDriver: ['Directory driver · Explorer', '目录驱动 · Explorer', 'ディレクトリドライバー · Explorer', 'Controlador de directorio · Explorer'],
    ordersExample: ['Orders · Work analytics', '订单示例 · Work 分析', '注文サンプル · Work 分析', 'Pedidos · Análisis de Work'],
    DRIVER_BACKEND: [
        'Explorer drivers use the host UI. Omit --backend.',
        'Explorer 驱动使用宿主界面，请移除 --backend。',
        'Explorer ドライバーではホスト UI を使用します。--backend を省略してください。',
        'Los controladores de Explorer usan la interfaz del host. Omite --backend.',
    ],
    backend: ['TypeScript backend', 'TypeScript 后端', 'TypeScript バックエンド', 'Backend en TypeScript'],
    type: ['App type', 'App 类型', 'App の種類', 'Tipo de aplicación'],
    events: ['Event Explorer', '事件浏览器', 'イベントエクスプローラー', 'Explorador de eventos'],
    notes: ['Local Notes', '本地笔记', 'ローカルノート', 'Notas locales'],
    home: ['Home', '首页', 'ホーム', 'Inicio'],
    blank: ['Blank App', '空白 App', '空の App', 'App en blanco'],
    starter: ['Starter', '项目模板', 'テンプレート', 'Plantilla'],
    install: ['Install dependencies?', '安装依赖吗？', '依存関係をインストールしますか？', '¿Instalar dependencias?'],
    created: ['Created', '已创建', '作成しました', 'Proyecto creado'],
    next: ['Next steps', '接下来', '次の手順', 'Siguientes pasos'],
    usage: ['Create a new Dory App in a new directory', '在新目录中创建 Dory App', '新しいディレクトリに Dory App を作成します', 'Crea una Dory App en un directorio nuevo'],
    options: [
        'Omit --template to choose interactively. --yes uses defaults, --no-install skips npm. --json runs without prompts.',
        '省略 --template 可交互选择模板。--yes 使用默认值，--no-install 跳过安装，--json 以非交互方式运行。',
        '--template を省略すると対話形式で選択できます。--yes は既定値を使い、--no-install はインストールを省略します。--json は非対話モードです。',
        'Omite --template para elegir en modo interactivo. --yes usa los valores predeterminados, --no-install omite la instalación y --json desactiva las preguntas.',
    ],
    UNSUPPORTED_BACKEND_LANGUAGE: [
        'Unsupported backend language. Use --backend typescript.',
        '暂不支持该后端语言。请使用 --backend typescript。',
        '未対応のバックエンド言語です。--backend typescript を指定してください。',
        'Lenguaje de backend no admitido. Usa --backend typescript.',
    ],
    INVALID_TEMPLATE: ['Unknown template.', '未知模板。', '不明なテンプレートです。', 'Plantilla desconocida.'],
    INVALID_ARGUMENTS: ['Invalid arguments.', '参数无效。', '引数が無効です。', 'Argumentos no válidos.'],
    INVALID_LOCALE: [
        'Choose --locale en, zh, ja or es.',
        '请使用 --locale en、zh、ja 或 es。',
        '--locale に en、zh、ja、es のいずれかを指定してください。',
        'Elige --locale en, zh, ja o es.',
    ],
    INVALID_NAME: [
        'Use a directory name of up to 70 letters, numbers and single hyphens, starting with a letter.',
        '目录名称最长 70 个字符，以英文字母开头，可包含数字及单个连字符。',
        'ディレクトリ名は英字で始め、英数字と単独のハイフンを使って 70 文字以内にしてください。',
        'El nombre del directorio debe empezar por una letra y tener hasta 70 letras, números y guiones simples.',
    ],
    DIRECTORY_EXISTS: [
        'That directory already exists. Choose a new directory.',
        '目录已存在，请选择新目录。',
        'ディレクトリが既に存在します。新しい名前を選んでください。',
        'Ese directorio ya existe. Elige uno nuevo.',
    ],
    CREATE_FAILED: [
        'Could not create the project. Check the parent directory and permissions.',
        '无法创建项目，请检查上级目录及权限。',
        '作成できません。親ディレクトリと権限を確認してください。',
        'No se pudo crear el proyecto. Revisa el directorio principal y los permisos.',
    ],
    INSTALL_FAILED: [
        'Could not install dependencies. Run npm install in the project to retry.',
        '依赖安装失败。进入项目目录并运行 npm install 重试。',
        '依存関係をインストールできません。プロジェクト内で npm install を再実行してください。',
        'No se pudieron instalar las dependencias. Ejecuta npm install en el proyecto para reintentar.',
    ],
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

export function viewTitle(key) {
    return { title: text('en', key), titleI18n: Object.fromEntries(languages.slice(1).map(locale => [locale, text(locale, key)])) };
}
