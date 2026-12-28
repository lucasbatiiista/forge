//! The few texts the app itself shows, in the system's language (the page has its own).

pub struct Texts {
    pub starting: &'static str,
    pub waiting_dev: &'static str,
    pub failed: &'static str,
    pub ended: &'static str,
    pub bad_settings: &'static str,
    pub retry: &'static str,
    pub busy: &'static str,
    pub background: &'static str,
    pub stop: &'static str,
    pub cancel: &'static str,
    pub open: &'static str,
    pub quit: &'static str,
}

const EN: Texts = Texts {
    starting: "Starting…",
    waiting_dev: "Waiting for the development server. Run: forge-dev ui",
    failed: "Forge could not start.",
    ended: "Forge stopped.",
    bad_settings: "The app's settings file has an error.",
    retry: "Try again",
    busy: "An agent is working. Close Forge anyway?",
    background: "Keep working in the background",
    stop: "Stop and close",
    cancel: "Cancel",
    open: "Open Forge",
    quit: "Stop and close",
};

const PT: Texts = Texts {
    starting: "Iniciando…",
    waiting_dev: "Aguardando o servidor de desenvolvimento. Execute: forge-dev ui",
    failed: "Não foi possível iniciar o Forge.",
    ended: "O Forge parou.",
    bad_settings: "O arquivo de configuração do app tem um erro.",
    retry: "Tentar de novo",
    busy: "Há um agente trabalhando. Fechar o Forge mesmo assim?",
    background: "Continuar em segundo plano",
    stop: "Parar e fechar",
    cancel: "Cancelar",
    open: "Abrir o Forge",
    quit: "Parar e fechar",
};

pub fn texts() -> &'static Texts {
    let portuguese = sys_locale::get_locale().is_some_and(|l| l.to_lowercase().starts_with("pt"));
    if portuguese {
        &PT
    } else {
        &EN
    }
}
