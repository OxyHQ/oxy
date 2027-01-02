const dict = {
  signin: {
    oneAccount: 'Ein Oxy-Konto für alle Oxy-Apps',
    oneAccountInApp: 'Ein Oxy-Konto für {{app}} und alle anderen Oxy-Apps',
    title: 'Anmelden',
    subtitle: 'Verwende dein Oxy-Konto',
    addAccountTitle: 'Weiteres Konto hinzufügen',
    addAccountSubtitle: 'Mit einem anderen Konto anmelden',
    actions: {
      continue: 'Fortfahren',
      back: 'Zurück',
    },
    createAccountLink: 'Neu bei Oxy? Konto erstellen',
    status: {
      signingIn: 'Anmeldung läuft…',
    },
    subtitleToApp: 'um mit {{app}} fortzufahren',
    or: 'Oder',
    orContinueWith: 'oder weiter mit',
    qr: {
      title: 'Hast du Commons auf deinem Smartphone?',
      instructions:
        'Scanne den QR-Code mit der Kamera deines Smartphones oder gib diesen Code in Commons ein, um dich anzumelden.',
      caption: 'Mit Commons scannen, um dich anzumelden',
      renew: 'Neuen Code anzeigen',
    },
    device: {
      codeHint: 'Prüfe, ob dein Smartphone diesen Code anzeigt',
      scan: 'Mit Commons auf deinem Smartphone scannen',
      typeCode: 'Oder öffne {{address}} auf deinem Smartphone und gib diesen Code ein',
      option1: 'Option 1',
      option2: 'Option 2',
      or: 'ODER',
      scanTitle: 'Scanne diesen QR-Code',
      scanHint: 'Öffne die Kamera deines Handys oder Commons und richte sie auf diesen Code.',
      codeTitle: 'Code eingeben',
      codeSteps:
        'Öffne diese Adresse auf deinem Handy oder Computer und gib den Code unten ein, wenn du danach gefragt wirst.',
    },
    errors: {
      rateLimited: 'Zu viele Versuche. Versuche es in {{seconds}} s erneut.',
      invalidCredentials:
        'Benutzername, E-Mail oder Passwort stimmen nicht. Wenn mehrere Konten diese E-Mail-Adresse nutzen, melde dich mit dem Benutzernamen an.',
      emailAccountsFull: 'Diese E-Mail-Adresse hat bereits so viele Konten, wie sie haben kann.',
      codeInvalid: 'Dieser Code stimmt nicht oder ist abgelaufen.',
      requestExpired: 'Diese Anmeldung ist abgelaufen. Sende eine neue E-Mail.',
      secondFactorInvalid: 'Dieser Code stimmt nicht. Versuch es mit dem aktuellen.',
      originNotAllowed: 'Die Anmeldung ist hier nicht verfügbar.',
      generic: 'Etwas ist schiefgelaufen. Bitte versuch es noch einmal.',
      notConfigured: 'Anmeldung nicht verfügbar',
      notConfiguredDescription:
        '{{app}} ist noch nicht für die Anmeldung eingerichtet. Wende dich an die Entwickler der App.',
      failed: 'Anmeldung konnte nicht gestartet werden',
      failedDescription: 'Etwas ist schiefgelaufen. Bitte versuch es noch einmal.',
    },
    emailAccounts: {
      title: 'Konto auswählen',
      description:
        '{{identifier}} hat mehrere Konten. Wähle das, mit dem du dich anmelden möchtest.',
    },
    chooser: {
      subtitleToApp: 'um mit {{app}} fortzufahren',
      title: 'Konto auswählen',
      subtitle: 'Fahre mit einem deiner Konten fort oder verwende ein anderes.',
      useAnother: 'Anderes Konto verwenden',
      continueAs: 'Weiter als {{name}}',
    },
    terms: {
      before: 'Wenn du fortfährst, akzeptierst du unsere',
      termsLink: 'Nutzungsbedingungen',
      and: 'und',
      privacyLink: 'Datenschutzerklärung',
    },
    noAccount: 'Noch kein Konto?',
    createAccount: 'Konto erstellen',
    identifier: {
      label: 'E-Mail oder Benutzername',
      placeholder: 'du@beispiel.de',
      required: 'Gib deine E-Mail-Adresse oder deinen Benutzernamen ein.',
    },
    checkEmail: {
      title: 'Sieh in deine E-Mails',
      description:
        'Wenn es ein Konto zu {{identifier}} gibt, haben wir ihm einen Code und einen Anmeldelink geschickt.',
      codeLabel: 'Code',
      codeHint: 'Gib den Code aus der E-Mail ein oder öffne ihren Link in diesem Browser.',
      codeHintApp: 'Gib den Code aus der E-Mail ein.',
      codeHasLetters: 'Enthält dein Code Buchstaben?',
      codeDigitsOnly: 'Besteht dein Code nur aus Ziffern?',
      resend: 'Neue E-Mail senden',
      resendIn: 'Neue E-Mail senden in {{seconds}} s',
      resent: 'Wir haben eine neue E-Mail geschickt.',
      retryLater:
        'Wir haben schon mehrere E-Mails geschickt. Warte ein paar Minuten und versuch es noch einmal.',
      usePassword: 'Stattdessen dein Passwort verwenden',
      differentAccount: 'Anderes Konto verwenden',
    },
    password: {
      title: 'Gib dein Passwort ein',
      label: 'Passwort',
      required: 'Gib dein Passwort ein.',
      forgot: 'Vergessen? Code per E-Mail anfordern',
    },
    secondFactor: {
      title: 'Bestätigung in zwei Schritten',
      description: 'Gib den Code aus deiner Authenticator-App ein.',
      backupDescription: 'Gib einen deiner Backup-Codes ein. Jeder funktioniert nur einmal.',
      label: 'Authenticator-Code',
      backupLabel: 'Backup-Code',
      useBackup: 'Backup-Code verwenden',
      useAuthenticator: 'Authenticator-App verwenden',
    },
    link: {
      approvedTitle: 'Du bist angemeldet',
      approvedDescription:
        'Geh zurück zur App, in der du die Anmeldung angefordert hast: Sie macht von selbst weiter. Du kannst diesen Tab schließen.',
      otherDeviceTitle: 'Öffne den Link im selben Browser',
      otherDeviceDescription:
        'Dieser Link funktioniert nur in dem Browser, in dem du die Anmeldung angefordert hast. Öffne ihn dort oder gib den Code aus der E-Mail in der App ein.',
      invalidTitle: 'Dieser Link kann nicht verwendet werden',
      invalidDescription:
        'Er ist abgelaufen oder wurde schon verwendet. Fordere in der App eine neue E-Mail an oder gib den Code aus der neuesten ein.',
    },
  },
  signup: {
    title: 'Erstelle dein Konto',
    subtitle: 'Wähle deinen Benutzernamen. Danach bestätigen wir deine E-Mail.',
    createInCommons: 'Stattdessen in Commons erstellen',
    backToSignInLink: 'Du hast schon ein Konto? Anmelden',
    username: {
      label: 'Benutzername',
      placeholder: 'deinname',
      required: 'Wähle einen Benutzernamen.',
      taken: 'Dieser Benutzername ist vergeben.',
    },
    email: {
      title: 'Wie lautet deine E-Mail-Adresse?',
      subtitle:
        'Damit meldest du dich an: Wir schicken dir jedes Mal einen Code. Niemand sonst sieht sie.',
      label: 'E-Mail',
      placeholder: 'du@beispiel.de',
      invalid: 'Gib eine gültige E-Mail-Adresse ein.',
    },
    commonsSubtitle:
      'Oder erstelle deine Identität in Commons und behalte deinen eigenen Schlüssel.',
    birthdate: {
      title: 'Wann bist du geboren?',
      subtitle:
        'Damit gelten die passenden Schutzeinstellungen für dein Alter. Niemand sonst sieht es.',
      label: 'Geburtsdatum',
      day: 'Tag',
      month: 'Monat',
      year: 'Jahr',
      required: 'Wähle dein Geburtsdatum.',
      guardianNote:
        'Wenn du unter 13 bist, braucht dein Konto einen Elternteil oder eine erziehungsberechtigte Person. Du lädst sie direkt nach dem Erstellen ein.',
    },
    laterNote:
      'Ein Passwort oder eine Authenticator-App kannst du später in den Sicherheitseinstellungen deines Kontos hinzufügen.',
  },
  accountSwitcher: {
    loading: 'Konten werden geladen...',
    qrHeadline: 'Melden Sie sich mit Ihrer Oxy-Identität an',
    signInWithOxy: 'Mit Oxy anmelden',
    signUpWithOxy: 'Mit Oxy registrieren',
    getCommons: 'Commons herunterladen',
    commonsNotInstalled:
      'Kein Commons? Holen Sie sich die App, um sich mit Ihrer Oxy-ID anzumelden.',
    showQrAnyway: 'Ich habe Commons auf einem anderen Gerät',
    switchWhileSignedInAs: 'Konto wechseln, angemeldet als {{name}}',
    manageOnDevice: 'Konten auf diesem Gerät verwalten',
    continueWithOxy: 'Mit Oxy fortfahren',
    havingTrouble: 'Gibt es ein Problem?',
    progress: {
      preparing: 'Anfrage wird vorbereitet',
      awaitingApproval: 'Warten auf Freigabe',
      scanWithCommons: 'Scannen Sie mit Commons auf Ihrem Telefon',
      continueInCommons: 'In Commons fortfahren',
      checkCommons: 'Prüfen Sie Commons auf Ihrem Telefon',
      openedInCommons: 'In Commons geöffnet',
      confirming: 'Identität wird bestätigt',
      confirmed: 'Identität bestätigt',
    },
    signInFailures: {
      denied: 'Die Anmeldung wurde in Commons abgelehnt.',
      expired: 'Die Anmeldeanfrage ist abgelaufen. Bitte versuchen Sie es erneut.',
      network: 'Oxy ist nicht erreichbar. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
      notConfigured: 'Diese App ist noch nicht für die Anmeldung eingerichtet.',
      unsupportedFlow: 'Diese Anmeldung kann hier nicht abgeschlossen werden.',
      claimFailed:
        'Die Anmeldung wurde genehmigt, konnte aber nicht abgeschlossen werden. Bitte versuchen Sie es erneut.',
      generic: 'Die Anmeldung ist fehlgeschlagen. Bitte versuchen Sie es erneut.',
    },
    linkOpenFailed: 'Der Link konnte nicht geöffnet werden. Bitte versuchen Sie es erneut.',
  },
  common: {
    stepOf: 'Schritt {{step}} von {{total}}',
    actions: {
      back: 'Zurück',
      continue: 'Fortfahren',
      next: 'Weiter',
      getStarted: 'Loslegen',
      createAccount: 'Konto erstellen',
      signIn: 'Anmelden',
      verify: 'Überprüfen',
      resetPassword: 'Passwort zurücksetzen',
      signedOut: 'Abgemeldet',
      close: 'Schließen',
      tryAgain: 'Erneut versuchen',
    },
    links: {
      recoverAccount: 'Ihr Konto wiederherstellen',
      signUp: 'Registrieren',
    },
    labels: {
      username: 'Benutzername',
      email: 'E-Mail',
      password: 'Passwort',
      confirmPassword: 'Passwort bestätigen',
    },
    revoke: 'Revoke',
    errors: {
      signOutAllFailed:
        'Beim Abmelden von allen Konten ist ein Problem aufgetreten. Bitte versuchen Sie es erneut.',
    },
  },
  notifications: {
    title: 'Notifications',
    subtitle: 'Manage push, email, and security alerts',
    updateError: 'Failed to update notification preferences',
    sections: {
      channels: 'Channels',
      alerts: 'Alerts',
      marketing: 'Marketing',
    },
    items: {
      push: {
        title: 'Push notifications',
        subtitle: 'Real-time alerts on your devices',
      },
      emailDigest: {
        title: 'Email digest',
        subtitle: 'Periodic summary of your account activity',
      },
      securityAlerts: {
        title: 'Security alerts',
        subtitle: 'Sign-ins, recovery codes, and key changes',
      },
      marketingEmails: {
        title: 'Marketing emails',
        subtitle: 'Product news and occasional offers',
      },
    },
  },
  preferences: {
    title: 'Preferences',
    subtitle: 'Theme, motion, and regional settings',
    sections: {
      appearance: 'Appearance',
      language: 'Language',
      region: 'Region',
    },
    theme: {
      light: 'Light',
      dark: 'Dark',
      system: 'System default',
    },
    items: {
      theme: {
        title: 'Theme',
      },
      reduceMotion: {
        title: 'Reduce motion',
        subtitle: 'Minimise animations across Oxy apps',
        systemOn: 'Following system: reduce motion is on',
      },
      language: {
        title: 'Language',
      },
      timezone: {
        title: 'Timezone',
        unknown: 'Unable to detect timezone',
      },
      about: {
        title: 'About preferences',
        subtitle: 'Preferences sync across every Oxy app you sign into',
      },
    },
  },
  connectedApps: {
    title: 'Connected apps',
    subtitle: 'Manage third-party app access',
    empty: {
      title: 'No connected apps',
      subtitle: 'Apps you authorize to sign in with your Oxy account will appear here',
    },
    item: {
      granted: 'Gewährt {{relative}}',
      lastUsed: 'Last used {{relative}}',
    },
    confirm: {
      title: 'Revoke access',
      message: "Revoke {{name}}'s access to your Oxy account?",
    },
    toasts: {
      revoked: 'Revoked access for {{name}}',
      revokeFailed: 'Failed to revoke access',
    },
  },
  accountMenu: {
    label: 'Kontomenü',
    manage: 'Ihr Oxy-Konto verwalten',
    viewProfile: 'Profil ansehen',
    addAnother: 'Weiteres Konto hinzufügen',
    signOutAll: 'Von allen Konten abmelden',
    open: 'Kontomenü',
    openHint: 'Öffnet das Kontomenü',
    openWithUser: 'Kontomenü für {{name}}',
    switching: 'Konto wird gewechselt…',
    signOutAccount: '{{name}} abmelden',
    greeting: 'Hallo, {{name}}!',
    switchAccount: 'Konto wechseln',
    storage: {
      title: 'Oxy-Speicher',
      usage: '{{used}} von {{total}} belegt',
      used: 'Belegt',
      free: 'Frei',
      unavailable: 'Nutzungsdetails nicht verfügbar',
      upgrade: 'Plan upgraden',
      manage: 'Speicher verwalten',
      encryptedApp: 'Verschlüsselte Dateien von {{app}}',
      encryptedOther: 'Andere verschlüsselte Dateien',
      encryptedNote:
        'Ende-zu-Ende-verschlüsselt. Nur die App kann sie öffnen, deshalb sind sie nicht in deinen Dateien.',
      freeUp: 'Speicherplatz freigeben',
      freeUpTitle: '{{size}} freigeben?',
      freeUpMessage:
        'Alles in „{{name}}“ wird endgültig gelöscht. Es lässt sich danach nicht mehr öffnen, weder in der App noch anderswo.',
      freeUpConfirm: 'Löschen',
      freedUp: '{{size}} freigegeben',
      freeUpFailed: 'Der Speicherplatz konnte nicht freigegeben werden. Versuche es erneut.',
    },
    data: 'Deine Daten bei Oxy',
    settings: 'Oxy-Einstellungen',
    help: 'Hilfe & Feedback',
    signOut: 'Abmelden',
    privacy: 'Datenschutzerklärung',
    terms: 'Nutzungsbedingungen',
  },
  emailCode: {
    title: 'Sieh in deine E-Mails',
    sentTo: 'Wir haben einen 6-stelligen Code an {{email}} geschickt.',
    label: 'Code',
    resend: 'Neuen Code senden',
    resent: 'Wir haben einen neuen Code geschickt.',
    changeEmail: 'Andere E-Mail verwenden',
    errors: {
      codeInvalid: 'Dieser Code stimmt nicht oder ist abgelaufen.',
      tooManyAttempts: 'Zu viele falsche Codes. Fordere einen neuen an.',
      expired: 'Das hat zu lange gedauert. Fang noch einmal an.',
      unavailable: 'Oxy kann gerade keine E-Mails senden. Versuch es später noch einmal.',
      rateLimited: 'Zu viele Codes. Versuch es später noch einmal.',
    },
  },
  deleteAccount: {
    errors: {
      paymentSettling:
        'Eine deiner Zahlungen wird noch verarbeitet. Warte, bis sie abgeschlossen ist, und lösche dann dein Konto.',
      paymentUnverified:
        'Wir konnten nicht prüfen, ob eine offene Zahlung von dir durchgegangen ist. Es wurde nichts gelöscht. Versuche es in ein paar Minuten noch einmal.',
      subscriptionActive: 'Du hast ein aktives Abo. Kündige es zuerst und lösche dann dein Konto.',
    },
    keyless: {
      subtitle:
        '@{{username}} und alles darin werden endgültig gelöscht. Gib deinen Benutzernamen ein und bestätige mit einem Code, den wir dir per E-Mail schicken.',
      action: 'Konto löschen',
      done: 'Dein Konto ist gelöscht.',
      doneDescription: 'Du wurdest abgemeldet.',
      keyed:
        'Dieses Konto nutzt Commons: Lösche es in Oxy Commons unter Einstellungen > Konto löschen, mit seinem Schlüssel.',
    },
    handoff: {
      elsewhereMessage:
        'Zum Löschen deines Kontos brauchst du deinen Identitätsschlüssel, und der ist nicht auf diesem Gerät. Öffne Oxy Commons auf dem Gerät, auf dem er liegt, und geh zu Einstellungen > Konto löschen.',
    },
  },
  linkCommons: {
    title: 'Commons verknüpfen',
    subtitle:
      'Behalte deinen eigenen Schlüssel: Verknüpfe Commons, und dieses Konto gehört nur dir. Seine E-Mail-Adresse wird gelöscht, und deine Wiederherstellungsphrase in Commons bringt dich zurück.',
    scan: 'Öffne Commons auf deinem Handy, wähle „Ich habe ein Oxy-Konto im Web“ und scanne diesen Code.',
    waiting: 'Warte auf Commons…',
    compareTitle: 'Prüfe den Code',
    compare: 'Commons zeigt denselben Code. Wenn nicht, brich ab.',
    confirm: 'Ja, Commons verknüpfen',
    cancel: 'Abbrechen',
    doneTitle: 'Commons ist verknüpft',
    done: 'Dieses Konto ist jetzt selbstverwahrt. Seine E-Mail-Adresse wurde gelöscht: Deine Wiederherstellungsphrase in Commons bringt dich zurück.',
    already: 'Dieses Konto nutzt bereits Commons.',
    expired: 'Dieser Code ist abgelaufen.',
    renew: 'Neuen Code anzeigen',
    failed: 'Commons konnte nicht verknüpft werden. Versuch es noch einmal.',
    confirmTitle: 'Verknüpfung bestätigen',
    confirmDescription:
      'Bestätige zum Abschluss mit einem Code, den wir dir per E-Mail schicken, dass du es bist.',
    confirmPasswordDescription: 'Bestätige zum Abschluss mit deinem Passwort, dass du es bist.',
    row: 'Behalte deinen eigenen Schlüssel mit Commons',
  },
  reauth: {
    title: 'Bestätige, dass du es bist',
    emailDescription:
      'Wir schicken einen Code an deine E-Mail-Adresse, um diese Änderung zu bestätigen.',
    sendCode: 'Code senden',
    codeSent: 'Wir haben einen 6-stelligen Code an deine E-Mail-Adresse geschickt.',
    codeLabel: 'Code aus der E-Mail',
    passwordLabel: 'Aktuelles Passwort',
    usePassword: 'Stattdessen dein Passwort verwenden',
    useEmail: 'Stattdessen Code per E-Mail erhalten',
    errors: {
      invalid: 'Das hat nicht geklappt. Prüfe deine Eingabe und versuch es noch einmal.',
      totpRequired: 'Gib auch den Code aus deiner Authenticator-App ein.',
    },
  },
  signInSecurity: {
    title: 'Anmeldung & Sicherheit',
    subtitle: 'E-Mail, Passwort, Authenticator-App und wo du angemeldet bist',
    methodsTitle: 'So meldest du dich an',
    notPersonal:
      'Nur ein persönliches Konto meldet sich mit E-Mail, Passwort oder Authenticator-App an.',
    loadFailed: 'Die Anmeldemethoden dieses Kontos konnten nicht geladen werden.',
    retry: 'Noch einmal versuchen',
    noEmailWarning:
      'Dieses Konto hat keine E-Mail-Adresse. Du meldest dich nur mit deinem Passwort an, und wenn du es vergisst, gibt es keinen Weg, das Konto zurückzubekommen.',
    status: {
      on: 'An',
      off: 'Aus',
    },
    commons: {
      title: 'Commons',
    },
    errors: {
      lastSignInMethod: 'Das ist deine einzige Anmeldemethode. Füge zuerst eine weitere hinzu.',
      passwordRequired: 'Lege zuerst ein Passwort fest und bestätige damit.',
      emailUnchanged: 'Das ist bereits deine E-Mail-Adresse.',
    },
    email: {
      title: 'E-Mail',
      none: 'Keine E-Mail',
      description: 'Anmeldecodes, Anmeldelinks und Sicherheitshinweise gehen an diese Adresse.',
      noneDescription:
        'Füge eine E-Mail-Adresse hinzu, um dich mit einem Code oder Link anzumelden und dein Konto zurückzubekommen, falls du dein Passwort vergisst.',
      change: 'E-Mail ändern',
      add: 'E-Mail hinzufügen',
      remove: 'E-Mail entfernen',
      removeNeedsPassword:
        'Lege zuerst ein Passwort fest, um deine E-Mail-Adresse zu entfernen: Es wird deine einzige Anmeldemethode.',
      newLabel: 'Neue E-Mail-Adresse',
      newDescription:
        'Wir schicken einen Code an die neue Adresse, um zu prüfen, dass sie dir gehört.',
      invalid: 'Gib eine gültige E-Mail-Adresse ein.',
      sendCode: 'Code senden',
      confirmTitle: 'Neue E-Mail bestätigen',
      confirmDescription:
        'Gib den Code ein, den wir an {{email}} geschickt haben, und bestätige dann, dass du es bist.',
      codeLabel: 'An die neue E-Mail gesendeter Code',
      save: 'E-Mail speichern',
      saved: 'Deine E-Mail-Adresse ist aktualisiert. Andere Geräte wurden abgemeldet.',
      removeTitle: 'Deine E-Mail-Adresse entfernen',
      removeDescription:
        'Du meldest dich dann nur noch mit deinem Passwort an. Wenn du es vergisst, gibt es keinen Weg, das Konto zurückzubekommen. Bestätige mit deinem Passwort.',
      removed: 'Deine E-Mail-Adresse wurde entfernt. Andere Geräte wurden abgemeldet.',
    },
    password: {
      title: 'Passwort',
      setTitle: 'Passwort festlegen',
      changeTitle: 'Passwort ändern',
      description:
        'Melde dich mit deinem Passwort statt mit einem Code per E-Mail an. Verwende mindestens {{min}} Zeichen.',
      newLabel: 'Neues Passwort',
      repeatLabel: 'Passwort wiederholen',
      tooShort: 'Verwende mindestens {{min}} Zeichen.',
      mismatch: 'Die Passwörter stimmen nicht überein.',
      signOutOthers: 'Überall sonst abmelden',
      save: 'Passwort speichern',
      saved: 'Dein Passwort ist gespeichert.',
      row: 'Optional: Mit Passwort anmelden',
      remove: 'Passwort entfernen',
      removeTitle: 'Dein Passwort entfernen',
      removeDescription:
        'Du meldest dich dann mit einem Code oder Link an, den wir an deine E-Mail-Adresse schicken.',
      removed: 'Dein Passwort wurde entfernt. Andere Geräte wurden abgemeldet.',
    },
    totp: {
      title: 'Authenticator-App',
      description:
        'Nach deinem E-Mail-Code oder Passwort fragt Oxy zusätzlich nach einem Code aus einer App wie Google Authenticator oder 1Password.',
      setUp: 'Einrichten',
      scan: 'Scanne diesen QR-Code mit deiner Authenticator-App oder gib den Einrichtungsschlüssel ein.',
      secretLabel: 'Einrichtungsschlüssel',
      codeLabel: 'Code aus der App',
      enable: 'Aktivieren',
      enabled: 'Die Authenticator-App ist aktiviert.',
      disable: 'Authenticator-App deaktivieren',
      disabled: 'Die Authenticator-App ist deaktiviert.',
      on: 'An',
      off: 'Aus',
      backupTitle: 'Speichere deine Backup-Codes',
      backupDescription:
        'Wenn du dein Handy verlierst, meldet dich jeder Code einmal an. Bewahre sie sicher auf: Sie werden nicht noch einmal angezeigt.',
      copy: 'Codes kopieren',
      copied: 'Backup-Codes kopiert.',
      savedThem: 'Ich habe sie gespeichert',
      regenerate: 'Neue Backup-Codes erhalten',
      regenerateDescription: 'Deine alten Backup-Codes funktionieren dann nicht mehr.',
      remaining: 'Noch {{count}} Backup-Codes übrig',
      row: 'Ein zweiter Schritt bei der Anmeldung',
      onWithCodes: 'An · noch {{count}} Backup-Codes übrig',
    },
  },
  fileManagement: {
    deleteFile: 'Datei löschen',
    confirm: 'Bestätigen',
    retry: 'Erneut versuchen',
    loadError: {
      description: 'Etwas ist schiefgelaufen. Prüfe deine Verbindung und versuche es erneut.',
    },
    moveToTrash: 'In den Papierkorb',
    moveToTrashCount: 'In den Papierkorb ({{count}})',
    appAccess: {
      title: 'Apps mit Zugriff',
      description:
        'Diese Apps können die Datei selbst öffnen. Widerrufe den Zugriff einer App, um ihr das zu entziehen.',
      empty: 'Keine App kann diese Datei selbst öffnen.',
      loadError: 'Die Apps mit Zugriff auf diese Datei konnten nicht geladen werden',
      via: {
        upload: 'Hat diese Datei für dich gespeichert',
        link: 'Von dir geteilt',
      },
      revoke: 'Widerrufen',
      confirm: {
        title: 'Zugriff von {{name}} widerrufen?',
        message:
          '{{name}} kann diese Datei dann nicht mehr öffnen, und jede Wiedergabe, die die App gestartet hat, endet sofort.',
      },
      toasts: {
        revoked: '{{name}} kann diese Datei nicht mehr öffnen',
        revokeFailed: 'Der Zugriff von {{name}} konnte nicht widerrufen werden',
      },
      a11y: {
        revoke: 'Zugriff von {{name}} auf diese Datei widerrufen',
      },
    },
    trashView: {
      title: 'Papierkorb',
      subtitle: 'Dateien wiederherstellen oder endgültig löschen',
      notice:
        'Dateien bleiben im Papierkorb, bis du sie wiederherstellst oder löschst, und zählen weiterhin zu deinem Speicher.',
      emptyTitle: 'Der Papierkorb ist leer',
      emptyDescription:
        'Dateien, die du in den Papierkorb verschiebst, erscheinen hier. Du kannst sie wiederherstellen oder endgültig löschen.',
      trashedOn: 'Am {{date}} in den Papierkorb verschoben',
      deleteForever: 'Endgültig löschen',
      loadError: 'Dein Papierkorb konnte nicht geladen werden',
      a11y: {
        restore: '{{name}} wiederherstellen',
        deleteForever: '{{name}} endgültig löschen',
      },
    },
    a11y: {
      moveToTrash: '{{name}} in den Papierkorb verschieben',
      deleteFile: '{{name}} löschen',
      openTrash: 'Papierkorb öffnen',
    },
    toasts: {
      movedToTrash:
        'In den Papierkorb verschoben. Du kannst die Datei aus dem Papierkorb wiederherstellen.',
      bulkMovedToTrash: '{{count}} Datei(en) in den Papierkorb verschoben',
      moveToTrashFailed: 'Die Datei konnte nicht in den Papierkorb verschoben werden',
      restored: 'Datei wiederhergestellt',
      notInTrash: 'Diese Datei ist nicht mehr im Papierkorb.',
      restoreFailed: 'Die Datei konnte nicht wiederhergestellt werden',
      deletedForever: 'Datei endgültig gelöscht',
      deleteSuccess: 'Datei gelöscht',
      deleteFailed: 'Die Datei konnte nicht gelöscht werden',
      fileNotFound: 'Datei nicht gefunden. Sie wurde möglicherweise bereits gelöscht.',
      noPermission: 'Du darfst diese Datei nicht löschen.',
      bulkDeleteSuccess: '{{count}} Datei(en) gelöscht',
      bulkDeleteFailed: '{{count}} Datei(en) konnten nicht gelöscht werden',
      bulkDeleteError: 'Die Dateien konnten nicht gelöscht werden',
    },
    confirms: {
      deleteFile:
        'Möchtest du „{{filename}}“ wirklich löschen? Das kann nicht rückgängig gemacht werden.',
      moveToTrash:
        '„{{filename}}“ in den Papierkorb verschieben? Die Datei wird nirgends mehr angezeigt, und du kannst sie aus dem Papierkorb wiederherstellen.',
      moveFilesToTrash:
        '{{count}} Datei(en) in den Papierkorb verschieben? Sie werden nirgends mehr angezeigt, und du kannst sie aus dem Papierkorb wiederherstellen.',
      deleteForever: '„{{filename}}“ endgültig löschen? Das kann nicht rückgängig gemacht werden.',
      deleteForeverInUse:
        '„{{filename}}“ wird noch an {{count}} Stelle(n) in deinen Apps verwendet. Beim Löschen verschwindet sie auch dort. Endgültig löschen?',
    },
  },
  follow: {
    pending: 'Angefragt',
    disabled: 'Hier aus',
    named: '{{label}}: {{name}}',
    verbs: {
      follow: {
        idle: 'Folgen',
        active: 'Folge ich',
        everywhere: 'Überall entfolgen',
        undo: 'Entfolgt diesem Konto',
        undoNamed: 'Entfolgt {{name}}',
        checking: 'Folgestatus wird geprüft',
        checkingNamed: 'Es wird geprüft, ob du {{name}} folgst',
      },
      subscribe: {
        idle: 'Abonnieren',
        active: 'Abonniert',
        everywhere: 'Überall abbestellen',
        undo: 'Beendet das Abo',
        undoNamed: 'Beendet das Abo von {{name}}',
        checking: 'Abo-Status wird geprüft',
        checkingNamed: 'Es wird geprüft, ob du {{name}} abonniert hast',
      },
      join: {
        idle: 'Beitreten',
        active: 'Beigetreten',
        everywhere: 'Überall austreten',
        undo: 'Tritt aus',
        undoNamed: 'Tritt aus {{name}} aus',
        checking: 'Mitgliedschaft wird geprüft',
        checkingNamed: 'Es wird geprüft, ob du Mitglied von {{name}} bist',
      },
      watch: {
        idle: 'Beobachten',
        active: 'Beobachtet',
        everywhere: 'Überall nicht mehr beobachten',
        undo: 'Beendet das Beobachten',
        undoNamed: 'Beendet das Beobachten von {{name}}',
        checking: 'Beobachtungsstatus wird geprüft',
        checkingNamed: 'Es wird geprüft, ob du {{name}} beobachtest',
      },
    },
    all: {
      idle: 'Allen folgen',
      hint: 'Folgt allen {{count}} Konten',
      hintOne: 'Folgt {{count}} Konto',
      undoHint: 'Entfolgt allen {{count}} Konten',
      undoHintOne: 'Entfolgt {{count}} Konto',
    },
    menu: {
      forDuration: '{{label}} für {{duration}}',
      showIn: 'In {{app}} anzeigen',
      hideIn: 'In {{app}} nicht anzeigen',
      thisApp: 'dieser App',
      options: '{{label}}: Optionen',
      optionsHint: 'Öffnet weitere Optionen',
    },
    durations: {
      day: '24 Stunden',
      threeDays: '72 Stunden',
      week: 'eine Woche',
    },
    errors: {
      update: 'Der Status konnte nicht aktualisiert werden',
      read: 'Der Status konnte nicht abgerufen werden',
      mode: 'Die Einstellung dieser App konnte nicht geändert werden',
      offline: 'Du bist offline. Prüfe deine Verbindung und versuche es erneut.',
      signedOut: 'Melde dich erneut an, um fortzufahren',
      forbidden: 'Diese App darf das nicht',
      notFound: 'Das ist nicht mehr verfügbar',
      rateLimited: 'Zu viele Versuche. Versuche es gleich noch einmal.',
    },
  },
  editProfile: {
    items: {
      displayName: {
        invalidChars: 'Nur Buchstaben, Leerzeichen, Bindestriche, Apostrophe und Punkte verwenden',
        invalidTitle: 'Nur einfachen Text ohne < oder > verwenden (bis zu 300 Zeichen)',
      },
    },
  },
  accounts: {
    create: {
      displayName: {
        invalidChars: 'Nur Buchstaben, Leerzeichen, Bindestriche, Apostrophe und Punkte verwenden',
        invalidTitle: 'Nur einfachen Text ohne < oder > verwenden (bis zu 300 Zeichen)',
      },
    },
    accountCategory: {
      news: 'Nachrichten',
      politics: 'Politik',
      business: 'Wirtschaft',
      startup: 'Startups und Gründung',
      finance: 'Finanzen und Geldanlage',
      crypto: 'Krypto und Web3',
      marketplace: 'Marktplatz und Kleinanzeigen',
      retail: 'Handel und E-Commerce',
      real_estate: 'Immobilien',
      agency: 'Immobilienagentur',
      landlord: 'Vermietung und Hausverwaltung',
      cooperative: 'Wohnungsgenossenschaft',
      architecture: 'Architektur und Bau',
      technology: 'Technologie',
      software: 'Software und Entwicklung',
      ai: 'KI und maschinelles Lernen',
      security: 'Sicherheit und Datenschutz',
      automation: 'Automatisierung und Tools',
      science: 'Wissenschaft und Forschung',
      education: 'Bildung und Weiterbildung',
      books: 'Bücher und Schreiben',
      health: 'Gesundheit und Medizin',
      fitness: 'Fitness und Wohlbefinden',
      sports: 'Sport',
      gaming: 'Gaming und E-Sport',
      music: 'Musik',
      film: 'Film und TV',
      podcast: 'Podcasts und Audio',
      art: 'Kunst und Design',
      photography: 'Fotografie',
      comedy: 'Comedy',
      food: 'Essen und Trinken',
      travel: 'Reisen und Orte',
      fashion: 'Mode und Beauty',
      home_garden: 'Haus und Garten',
      diy: 'Heimwerken und Selbermachen',
      automotive: 'Auto und Verkehr',
      animals: 'Tiere',
      family: 'Familie und Erziehung',
      nonprofit: 'Gemeinnützig und Wohltätigkeit',
      government: 'Verwaltung und öffentlicher Sektor',
      community: 'Lokale Gemeinschaft',
      activism: 'Aktivismus und Interessenvertretung',
      environment: 'Umwelt und Nachhaltigkeit',
      religion: 'Religion und Spiritualität',
      other: 'Sonstiges',
    },
    members: {
      title: 'Mitglieder',
    },
    settings: {
      title: 'Kontoeinstellungen',
      subtitle: 'Profil, Mitglieder und Zugriff dieses Kontos verwalten.',
      save: 'Änderungen speichern',
      displayName: {
        label: 'Anzeigename',
        invalidChars: 'Nur Buchstaben, Leerzeichen, Bindestriche, Apostrophe und Punkte verwenden',
        invalidTitle: 'Nur einfachen Text ohne < oder > verwenden (bis zu 300 Zeichen)',
      },
      bio: {
        label: 'Bio (optional)',
      },
      picture: {
        change: 'Bild ändern',
      },
      categories: {
        title: 'Kategorien',
        footer:
          'Die erste Kategorie ist die Hauptkategorie, die im Profil angezeigt wird. Bis zu {{max}}.',
        primary: 'Hauptkategorie',
        makePrimary: 'Zur Hauptkategorie machen',
        remove: '{{category}} entfernen',
        add: 'Kategorie hinzufügen',
        atCap: 'Bis zu {{max}}. Entferne eine, um eine andere hinzuzufügen.',
        unavailable: 'Kategorie nicht verfügbar',
      },
      sections: {
        access: 'Zugriff',
        dangerZone: 'Gefahrenbereich',
      },
      members: {
        subtitle: 'Personen einladen und Rollen verwalten',
      },
      archive: {
        title: 'Konto archivieren',
        subtitle: 'Dieses Konto deaktivieren',
        confirmTitle: 'Konto archivieren',
        confirmDescription:
          'Dieses Konto archivieren? Es wird deaktiviert und seine Mitglieder verlieren den Zugriff.',
      },
      errors: {
        missingAccount: 'Kein Konto ausgewählt.',
      },
      toasts: {
        saved: 'Konto aktualisiert',
        saveFailed: 'Konto konnte nicht aktualisiert werden',
        archived: 'Konto archiviert',
        archiveFailed: 'Konto konnte nicht archiviert werden',
      },
    },
  },
  uploadQuality: {
    title: 'Upload-Qualität',
    section: 'Qualität',
    standard: {
      title: 'Standardqualität',
      subtitle: 'Schneller gesendet, kleinere Dateien',
    },
    hd: {
      title: 'HD-Qualität',
      subtitle: 'Langsamer gesendet, bis zu 6-mal größer',
    },
    original: {
      title: 'Originalqualität',
      subtitle: 'Beste verfügbare Qualität, das Senden kann länger dauern',
    },
    plus: 'Plus',
    badges: {
      sd: 'SD',
      hd: 'HD',
      max: 'MAX',
    },
    footer: {
      posts: 'Wähle die Standardqualität für Fotos und Videos, die du in Beiträgen teilst.',
      chats: 'Wähle die Standardqualität für Fotos und Videos, die du in Chats sendest.',
    },
    saveFailed: 'Die Upload-Qualität konnte nicht gespeichert werden. Versuche es erneut.',
  },
  productPlus: {
    subscribe: 'Abonnieren',
    exploreOxyOne: 'Oxy One entdecken',
    title: 'Mit Peable bezahlen',
    taxInclusivePeriod: {
      month: 'Pro Monat, inkl. Steuern',
      year: 'Pro Jahr, inkl. Steuern',
    },
    taxInclusiveSuffix: {
      month: '/ Monat, inkl. Steuern',
      year: '/ Jahr, inkl. Steuern',
    },
    pricingUnavailable: 'Preis nicht verfügbar',
    comingSoon: 'Demnächst',
    included: 'Du hast bereits {{product}}.',
    cadenceMonth: 'Monatlich',
    cadenceYearShort: 'Jährlich',
    cadenceYear: 'Jährlich · 20 % sparen',
    cadenceLabel: 'Abrechnungszeitraum',
    annualDiscount: 'Spare 20 % mit jährlicher Abrechnung.',
    signInRequired:
      'Melde dich an, um zu abonnieren oder zu prüfen, ob du bereits {{product}} hast.',
    pending:
      'Die Zahlung ist ausstehend. Wenn du dieses Fenster schließt, wird eine bereits autorisierte Zahlung nicht storniert.',
    closed:
      'Dieser Checkout ist abgelaufen. Schließe dieses Fenster und abonniere erneut, um einen neuen Checkout zu starten.',
    fulfilled: 'Oxy hat dieses Abo bestätigt. Der Zugang wird über dein Oxy-Konto verwaltet.',
    unavailable: 'Wir bereiten die {{product}}-Abos vor. Du kannst hier bald mit Peable bezahlen.',
    notReady: 'Wir bereiten die {{product}}-Abos vor. Du kannst hier bald mit Peable bezahlen.',
    unavailableInCountry:
      'Wir können noch nicht im Vereinigten Königreich verkaufen. Wir werden es eröffnen, sobald unsere britische Steuerregistrierung abgeschlossen ist.',
    review:
      'Diese Zahlung muss geprüft werden. Starte keine weitere Zahlung. Prüfe dein Konto, bevor du es erneut versuchst.',
    rateLimited:
      'Bei den Zahlungen ist gerade viel los. Warte einen Moment und fahre dann fort, um denselben Checkout erneut zu versuchen.',
    providerUnavailable:
      'Der Zahlungsanbieter ist vorübergehend nicht erreichbar. Versuche es in ein paar Augenblicken erneut, um denselben Checkout fortzusetzen.',
    failed:
      'Wir konnten den Zahlungsstatus nicht bestätigen. Versuche es erneut, um denselben Checkout fortzusetzen.',
    monthlyPrice: '{{price}} / Monat, inkl. Steuern',
    yearlyPrice: '{{price}} / Jahr, inkl. Steuern',
    immediateStart:
      'Ich akzeptiere die {{terms}} und möchte sofort starten; wenn ich innerhalb von 14 Tagen widerrufe, erhalte ich den ungenutzten Anteil zurück.',
    termsLink: 'Bedingungen',
    oneTerms: 'Nutzungsbedingungen, Abschnitt 25 (Oxy One)',
    signIn: 'Zum Fortfahren anmelden',
    continue: 'Weiter zur Zahlung',
    checkStatus: 'Zahlungsstatus prüfen',
    billingCountryChoose: 'Land auswählen',
    billingCountry: 'Rechnungsland',
    countrySearch: 'Länder suchen',
    noCountryMatches: 'Keine Treffer',
    checkout: {
      dueToday: 'Heute fällig',
      cardHint: 'Du gibst deine Karte auf der sicheren Zahlungsseite von Peable ein.',
      cancelAnytime: 'Jederzeit kündbar unter {{settings}} → Plus',
    },
    settings: {
      firstRenewal: 'Erste Verlängerung bei Abschluss heute: {{date}}',
      cancel: 'Abo kündigen',
      renews: 'Verlängerung am {{date}}',
      canceled: 'Kündigung vorgemerkt. Plus endet am {{date}}.',
      status: 'Die Zahlung erfordert deine Aufmerksamkeit.',
      noSubscription: 'Kein eigenständiges Plus-Abo.',
      loadFailed: 'Dein Plus-Abo konnte nicht geladen werden.',
      cancelFailed: 'Dein Abo konnte nicht gekündigt werden. Versuche es erneut.',
      withdraw: 'Vertrag hier widerrufen',
      confirmWithdrawal: 'Widerruf bestätigen',
      withdrawalReceived:
        'Dein Widerruf ist eingegangen. Die Bestätigung findest du in deinen E-Mails.',
      withdrawalFailed: 'Der Widerruf konnte nicht gesendet werden. Versuche es erneut.',
    },
  },
  tv: {
    profiles: {
      title: 'Wer schaut gerade?',
      add: 'Profil hinzufügen',
      signOut: '{{name}} abmelden',
      signOutTitle: '{{name}} auf diesem Fernseher abmelden?',
    },
  },
};
export default dict;
