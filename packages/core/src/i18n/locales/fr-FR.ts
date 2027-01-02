const dict = {
  signin: {
    oneAccount: 'Un seul compte Oxy pour toutes les applications Oxy',
    oneAccountInApp: 'Un seul compte Oxy pour {{app}} et les autres applications Oxy',
    title: 'Se connecter',
    subtitle: 'Utilisez votre compte Oxy',
    addAccountTitle: 'Ajouter un autre compte',
    addAccountSubtitle: 'Se connecter avec un autre compte',
    actions: {
      continue: 'Continuer',
      back: 'Retour',
    },
    createAccountLink: 'Nouveau sur Oxy ? Créez un compte',
    status: {
      signingIn: 'Connexion…',
    },
    subtitleToApp: 'pour continuer vers {{app}}',
    or: 'Ou',
    orContinueWith: 'ou continuer avec',
    qr: {
      title: 'Vous avez Commons sur votre téléphone ?',
      instructions:
        'Scannez le QR code avec l’appareil photo de votre téléphone ou saisissez ce code dans Commons pour vous connecter.',
      caption: 'Scannez avec Commons pour vous connecter',
      renew: 'Afficher un nouveau code',
    },
    device: {
      codeHint: 'Vérifiez que votre téléphone affiche ce code',
      scan: 'Scannez avec Commons sur votre téléphone',
      typeCode: 'Ou ouvrez {{address}} sur votre téléphone et saisissez ce code',
      option1: 'Option 1',
      option2: 'Option 2',
      or: 'OU',
      scanTitle: 'Scannez ce code QR',
      scanHint: "Ouvrez l'appareil photo de votre téléphone ou Commons et visez ce code.",
      codeTitle: 'Saisissez un code',
      codeSteps:
        'Allez à cette adresse sur votre téléphone ou votre ordinateur et saisissez le code ci-dessous quand il vous est demandé.',
    },
    errors: {
      rateLimited: 'Trop de tentatives. Réessayez dans {{seconds}} s.',
      invalidCredentials:
        "Le nom d'utilisateur, l'e-mail ou le mot de passe est incorrect. Si plusieurs comptes utilisent cet e-mail, connectez-vous avec le nom d'utilisateur.",
      emailAccountsFull: 'Cet e-mail a déjà le nombre maximal de comptes.',
      codeInvalid: "Ce code n'est pas bon, ou il a expiré.",
      requestExpired: 'Cette connexion a expiré. Envoyez un nouvel e-mail.',
      secondFactorInvalid: "Ce code n'est pas bon. Essayez le code actuel.",
      originNotAllowed: "La connexion n'est pas disponible ici.",
      generic: 'Un problème est survenu. Veuillez réessayer.',
      notConfigured: "La connexion n'est pas disponible",
      notConfiguredDescription:
        "{{app}} n'est pas encore configurée pour la connexion. Contactez le développeur de l'application.",
      failed: 'Impossible de lancer la connexion',
      failedDescription: 'Un problème est survenu. Veuillez réessayer.',
    },
    emailAccounts: {
      title: 'Choisissez un compte',
      description:
        '{{identifier}} a plusieurs comptes. Choisissez celui avec lequel vous connecter.',
    },
    chooser: {
      subtitleToApp: 'pour continuer vers {{app}}',
      title: 'Choisissez un compte',
      subtitle: "Continuez avec l'un de vos comptes, ou utilisez-en un autre.",
      useAnother: 'Utiliser un autre compte',
      continueAs: 'Continuer en tant que {{name}}',
    },
    terms: {
      before: 'En continuant, vous acceptez nos',
      termsLink: 'Conditions d’utilisation',
      and: 'et notre',
      privacyLink: 'Politique de confidentialité',
    },
    noAccount: 'Pas encore de compte ?',
    createAccount: 'Créer un compte',
    identifier: {
      label: "E-mail ou nom d'utilisateur",
      placeholder: 'vous@exemple.com',
      required: "Saisissez votre e-mail ou votre nom d'utilisateur.",
    },
    checkEmail: {
      title: 'Consultez vos e-mails',
      description:
        'Si un compte correspond à {{identifier}}, nous lui avons envoyé un code et un lien de connexion.',
      codeLabel: 'Code',
      codeHint: "Saisissez le code de l'e-mail, ou ouvrez son lien dans ce navigateur.",
      codeHintApp: "Saisissez le code de l'e-mail.",
      codeHasLetters: 'Votre code contient des lettres ?',
      codeDigitsOnly: 'Votre code ne contient que des chiffres ?',
      resend: 'Envoyer un nouvel e-mail',
      resendIn: 'Envoyer un nouvel e-mail dans {{seconds}} s',
      resent: 'Nous avons envoyé un nouvel e-mail.',
      retryLater:
        'Nous avons déjà envoyé plusieurs e-mails. Attendez quelques minutes et réessayez.',
      usePassword: 'Utiliser plutôt votre mot de passe',
      differentAccount: 'Utiliser un autre compte',
    },
    password: {
      title: 'Saisissez votre mot de passe',
      label: 'Mot de passe',
      required: 'Saisissez votre mot de passe.',
      forgot: 'Oublié ? Recevez un code par e-mail',
    },
    secondFactor: {
      title: 'Validation en deux étapes',
      description: "Saisissez le code de votre application d'authentification.",
      backupDescription:
        "Saisissez l'un de vos codes de secours. Chacun ne fonctionne qu'une fois.",
      label: "Code d'authentification",
      backupLabel: 'Code de secours',
      useBackup: 'Utiliser un code de secours',
      useAuthenticator: "Utiliser votre application d'authentification",
    },
    link: {
      approvedTitle: 'Vous êtes connecté',
      approvedDescription:
        "Revenez à l'application où vous avez demandé à vous connecter : elle continue toute seule. Vous pouvez fermer cet onglet.",
      otherDeviceTitle: 'Ouvrez le lien dans le même navigateur',
      otherDeviceDescription:
        "Ce lien ne fonctionne que dans le navigateur où vous avez demandé à vous connecter. Ouvrez-le là-bas, ou saisissez le code de l'e-mail dans l'application.",
      invalidTitle: 'Ce lien ne peut pas être utilisé',
      invalidDescription:
        "Il a expiré ou a déjà été utilisé. Demandez un nouvel e-mail dans l'application, ou saisissez le code du plus récent.",
    },
  },
  signup: {
    title: 'Créez votre compte',
    subtitle: "Choisissez votre nom d'utilisateur. Nous confirmerons ensuite votre e-mail.",
    createInCommons: 'La créer plutôt dans Commons',
    backToSignInLink: 'Vous avez déjà un compte ? Connectez-vous',
    username: {
      label: "Nom d'utilisateur",
      placeholder: 'votrenom',
      required: "Choisissez un nom d'utilisateur.",
      taken: "Ce nom d'utilisateur est déjà pris.",
    },
    email: {
      title: 'Quelle est votre adresse e-mail ?',
      subtitle:
        "Elle sert à vous connecter : nous vous envoyons un code à chaque fois. Personne d'autre ne la voit.",
      label: 'E-mail',
      placeholder: 'vous@exemple.com',
      invalid: 'Saisissez une adresse e-mail valide.',
    },
    commonsSubtitle: 'Ou créez votre identité dans Commons, et gardez votre propre clé.',
    birthdate: {
      title: 'Quelle est votre date de naissance ?',
      subtitle:
        'Elle sert à appliquer les protections adaptées à votre âge. Personne d’autre ne la voit.',
      label: 'Date de naissance',
      day: 'Jour',
      month: 'Mois',
      year: 'Année',
      required: 'Choisissez votre date de naissance.',
      guardianNote:
        'Si vous avez moins de 13 ans, votre compte a besoin d’un parent ou d’un tuteur. Vous l’invitez juste après l’avoir créé.',
    },
    laterNote:
      "Vous pourrez ajouter un mot de passe ou une application d'authentification plus tard, dans les paramètres de sécurité de votre compte.",
  },
  accountSwitcher: {
    loading: 'Chargement des comptes...',
    qrHeadline: 'Connectez-vous avec votre identité Oxy',
    signInWithOxy: 'Se connecter avec Oxy',
    signUpWithOxy: "S'inscrire avec Oxy",
    getCommons: 'Obtenir Commons',
    commonsNotInstalled:
      "Pas de Commons ? Téléchargez l'app pour vous connecter avec votre Oxy ID.",
    showQrAnyway: "J'ai Commons sur un autre appareil",
    switchWhileSignedInAs: 'Changer de compte, connecté en tant que {{name}}',
    manageOnDevice: 'Gérer les comptes sur cet appareil',
    continueWithOxy: 'Continuer avec Oxy',
    havingTrouble: 'Un problème ?',
    progress: {
      preparing: 'Préparation de la demande',
      awaitingApproval: "En attente d'approbation",
      scanWithCommons: 'Scannez avec Commons sur votre téléphone',
      continueInCommons: 'Continuez dans Commons',
      checkCommons: 'Consultez Commons sur votre téléphone',
      openedInCommons: 'Ouvert dans Commons',
      confirming: "Confirmation de l'identité",
      confirmed: 'Identité confirmée',
    },
    signInFailures: {
      denied: 'La connexion a été refusée dans Commons.',
      expired: 'La demande de connexion a expiré. Veuillez réessayer.',
      network: 'Impossible de joindre Oxy. Vérifiez votre connexion et réessayez.',
      notConfigured: "Cette app n'est pas encore configurée pour la connexion.",
      unsupportedFlow: 'Cette connexion ne peut pas être finalisée ici.',
      claimFailed:
        "La connexion a été approuvée, mais nous n'avons pas pu la finaliser. Veuillez réessayer.",
      generic: 'La connexion a échoué. Veuillez réessayer.',
    },
    linkOpenFailed: "Impossible d'ouvrir le lien. Veuillez réessayer.",
  },
  common: {
    stepOf: 'Étape {{step}} sur {{total}}',
    actions: {
      back: 'Retour',
      continue: 'Continuer',
      next: 'Suivant',
      getStarted: 'Commencer',
      createAccount: 'Créer un compte',
      signIn: 'Se connecter',
      verify: 'Vérifier',
      resetPassword: 'Réinitialiser le mot de passe',
      signedOut: 'Déconnecté',
      close: 'Fermer',
      tryAgain: 'Réessayer',
    },
    links: {
      recoverAccount: 'Récupérer votre compte',
      signUp: "S'inscrire",
    },
    labels: {
      username: "Nom d'utilisateur",
      email: 'Email',
      password: 'Mot de passe',
      confirmPassword: 'Confirmer le mot de passe',
    },
    revoke: 'Revoke',
    errors: {
      signOutAllFailed:
        'Un problème est survenu lors de la déconnexion de tous les comptes. Veuillez réessayer.',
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
      granted: 'Accordé {{relative}}',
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
    label: 'Menu du compte',
    manage: 'Gérer votre compte Oxy',
    viewProfile: 'Voir le profil',
    addAnother: 'Ajouter un autre compte',
    signOutAll: 'Se déconnecter de tous les comptes',
    open: 'Menu du compte',
    openHint: 'Ouvre le menu du compte',
    openWithUser: 'Menu du compte de {{name}}',
    switching: 'Changement de compte…',
    signOutAccount: 'Déconnecter {{name}}',
    greeting: 'Bonjour, {{name}} !',
    switchAccount: 'Changer de compte',
    storage: {
      title: 'Stockage Oxy',
      usage: '{{used}} sur {{total}} utilisés',
      used: 'Utilisé',
      free: 'Libre',
      unavailable: "Détails d'utilisation indisponibles",
      upgrade: "Améliorer l'offre",
      manage: 'Gérer le stockage',
      encryptedApp: 'Fichiers chiffrés de {{app}}',
      encryptedOther: 'Autres fichiers chiffrés',
      encryptedNote:
        'Chiffrés de bout en bout. Seule l’app peut les ouvrir, ils ne figurent donc pas dans vos fichiers.',
      freeUp: 'Libérer de l’espace',
      freeUpTitle: 'Libérer {{size}} ?',
      freeUpMessage:
        'Tout le contenu de « {{name}} » sera supprimé définitivement. Il ne pourra plus être ouvert, ni dans l’app ni ailleurs.',
      freeUpConfirm: 'Supprimer',
      freedUp: '{{size}} libérés',
      freeUpFailed: 'Impossible de libérer l’espace. Réessayez.',
    },
    data: 'Vos données dans Oxy',
    settings: 'Paramètres Oxy',
    help: 'Aide et commentaires',
    signOut: 'Se déconnecter',
    privacy: 'Politique de confidentialité',
    terms: "Conditions d'utilisation",
  },
  emailCode: {
    title: 'Consultez vos e-mails',
    sentTo: 'Nous avons envoyé un code à 6 chiffres à {{email}}.',
    label: 'Code',
    resend: 'Envoyer un nouveau code',
    resent: 'Nous avons envoyé un nouveau code.',
    changeEmail: 'Utiliser un autre e-mail',
    errors: {
      codeInvalid: "Ce code n'est pas bon, ou il a expiré.",
      tooManyAttempts: 'Trop de codes erronés. Demandez-en un nouveau.',
      expired: 'Trop de temps a passé. Recommencez.',
      unavailable: "Oxy ne peut pas envoyer d'e-mails pour le moment. Réessayez plus tard.",
      rateLimited: 'Trop de codes. Réessayez plus tard.',
    },
  },
  deleteAccount: {
    errors: {
      paymentSettling:
        "Un de tes paiements est encore en cours de traitement. Attends qu'il soit terminé, puis supprime ton compte.",
      paymentUnverified:
        "Nous n'avons pas pu vérifier si un de tes paiements resté ouvert a abouti. Rien n'a été supprimé. Réessaie dans quelques minutes.",
      subscriptionActive: "Tu as un abonnement actif. Annule-le d'abord, puis supprime ton compte.",
    },
    keyless: {
      subtitle:
        "@{{username}} et tout son contenu sont supprimés définitivement. Saisissez votre nom d'utilisateur, puis confirmez avec un code que nous vous envoyons par e-mail.",
      action: 'Supprimer le compte',
      done: 'Votre compte est supprimé.',
      doneDescription: 'Vous avez été déconnecté.',
      keyed:
        'Ce compte utilise Commons : supprimez-le dans Oxy Commons, Réglages > Supprimer le compte, avec sa clé.',
    },
    handoff: {
      elsewhereMessage:
        "La suppression de votre compte nécessite votre clé d'identité, et elle n'est pas sur cet appareil. Ouvrez Oxy Commons sur l'appareil qui la détient et allez dans Réglages > Supprimer le compte.",
    },
  },
  linkCommons: {
    title: 'Associer Commons',
    subtitle:
      "Gardez votre propre clé : associez Commons et ce compte n'appartient qu'à vous. Son e-mail est supprimé, et votre phrase de récupération dans Commons vous permet d'y revenir.",
    scan: 'Sur votre téléphone, ouvrez Commons, choisissez « J’ai un compte Oxy sur le web » et scannez ce code.',
    waiting: 'En attente de Commons…',
    compareTitle: 'Vérifiez le code',
    compare: 'Commons affiche le même code. Sinon, annulez.',
    confirm: 'Oui, associer Commons',
    cancel: 'Annuler',
    doneTitle: 'Commons est associé',
    done: "Ce compte est désormais en autogarde. Son e-mail a été supprimé : votre phrase de récupération dans Commons vous permet d'y revenir.",
    already: 'Ce compte utilise déjà Commons.',
    expired: 'Ce code a expiré.',
    renew: 'Afficher un nouveau code',
    failed: "Commons n'a pas pu être associé. Réessayez.",
    confirmTitle: "Confirmez l'association",
    confirmDescription:
      "Pour terminer, confirmez qu'il s'agit bien de vous avec un code que nous vous envoyons par e-mail.",
    confirmPasswordDescription:
      "Pour terminer, confirmez qu'il s'agit bien de vous avec votre mot de passe.",
    row: 'Gardez votre propre clé avec Commons',
  },
  reauth: {
    title: "Confirmez qu'il s'agit bien de vous",
    emailDescription:
      'Nous allons envoyer un code à votre adresse e-mail pour confirmer ce changement.',
    sendCode: 'Envoyer le code',
    codeSent: 'Nous avons envoyé un code à 6 chiffres à votre adresse e-mail.',
    codeLabel: 'Code reçu par e-mail',
    passwordLabel: 'Mot de passe actuel',
    usePassword: 'Utiliser plutôt votre mot de passe',
    useEmail: 'Recevoir plutôt un code par e-mail',
    errors: {
      invalid: "Cela n'a pas fonctionné. Vérifiez votre saisie et réessayez.",
      totpRequired: "Saisissez aussi le code de votre application d'authentification.",
    },
  },
  signInSecurity: {
    title: 'Connexion et sécurité',
    subtitle:
      "E-mail, mot de passe, application d'authentification et appareils où vous êtes connecté",
    methodsTitle: 'Comment vous vous connectez',
    notPersonal:
      "Seul un compte personnel se connecte avec un e-mail, un mot de passe ou une application d'authentification.",
    loadFailed: 'Impossible de charger les modes de connexion de ce compte.',
    retry: 'Réessayer',
    noEmailWarning:
      "Ce compte n'a pas d'e-mail. Vous vous connectez uniquement avec votre mot de passe et, si vous l'oubliez, il n'y a aucun moyen de récupérer le compte.",
    status: {
      on: 'Activé',
      off: 'Désactivé',
    },
    commons: {
      title: 'Commons',
    },
    errors: {
      lastSignInMethod: "C'est votre seul moyen de vous connecter. Ajoutez-en d'abord un autre.",
      passwordRequired: "Définissez d'abord un mot de passe, puis confirmez avec celui-ci.",
      emailUnchanged: "C'est déjà votre adresse e-mail.",
    },
    email: {
      title: 'E-mail',
      none: "Pas d'e-mail",
      description:
        'Les codes et liens de connexion ainsi que les alertes de sécurité sont envoyés à cette adresse.',
      noneDescription:
        'Ajoutez un e-mail pour vous connecter avec un code ou un lien, et pour récupérer votre compte si vous oubliez votre mot de passe.',
      change: "Modifier l'e-mail",
      add: 'Ajouter un e-mail',
      remove: "Supprimer l'e-mail",
      removeNeedsPassword:
        "Pour supprimer votre e-mail, définissez d'abord un mot de passe : ce sera votre seul moyen de vous connecter.",
      newLabel: 'Nouvelle adresse e-mail',
      newDescription:
        "Nous enverrons un code à la nouvelle adresse pour vérifier qu'elle est bien à vous.",
      invalid: 'Saisissez une adresse e-mail valide.',
      sendCode: 'Envoyer le code',
      confirmTitle: 'Confirmez le nouvel e-mail',
      confirmDescription:
        "Saisissez le code envoyé à {{email}}, puis confirmez qu'il s'agit bien de vous.",
      codeLabel: 'Code envoyé au nouvel e-mail',
      save: "Enregistrer l'e-mail",
      saved: 'Votre e-mail est mis à jour. Les autres appareils ont été déconnectés.',
      removeTitle: 'Supprimer votre e-mail',
      removeDescription:
        "Vous vous connecterez uniquement avec votre mot de passe. Si vous l'oubliez, il n'y a aucun moyen de récupérer le compte. Confirmez avec votre mot de passe.",
      removed: 'Votre e-mail a été supprimé. Les autres appareils ont été déconnectés.',
    },
    password: {
      title: 'Mot de passe',
      setTitle: 'Définir un mot de passe',
      changeTitle: 'Modifier votre mot de passe',
      description:
        "Connectez-vous avec votre mot de passe plutôt qu'avec un code par e-mail. Utilisez au moins {{min}} caractères.",
      newLabel: 'Nouveau mot de passe',
      repeatLabel: 'Confirmez le mot de passe',
      tooShort: 'Utilisez au moins {{min}} caractères.',
      mismatch: 'Les mots de passe ne correspondent pas.',
      signOutOthers: 'Se déconnecter partout ailleurs',
      save: 'Enregistrer le mot de passe',
      saved: 'Votre mot de passe est enregistré.',
      row: 'Facultatif : se connecter avec un mot de passe',
      remove: 'Supprimer le mot de passe',
      removeTitle: 'Supprimer votre mot de passe',
      removeDescription:
        'Vous vous connecterez avec un code ou un lien envoyé à votre adresse e-mail.',
      removed: 'Votre mot de passe a été supprimé. Les autres appareils ont été déconnectés.',
    },
    totp: {
      title: "Application d'authentification",
      description:
        "Après votre code par e-mail ou votre mot de passe, Oxy vous demande aussi un code provenant d'une application comme Google Authenticator ou 1Password.",
      setUp: 'Configurer',
      scan: "Scannez ce code QR avec votre application d'authentification, ou saisissez la clé de configuration.",
      secretLabel: 'Clé de configuration',
      codeLabel: "Code de l'application",
      enable: 'Activer',
      enabled: "L'application d'authentification est activée.",
      disable: "Désactiver l'application d'authentification",
      disabled: "L'application d'authentification est désactivée.",
      on: 'Activée',
      off: 'Désactivée',
      backupTitle: 'Enregistrez vos codes de secours',
      backupDescription:
        'Si vous perdez votre téléphone, chaque code vous connecte une fois. Conservez-les en lieu sûr : ils ne seront plus affichés.',
      copy: 'Copier les codes',
      copied: 'Codes de secours copiés.',
      savedThem: 'Je les ai enregistrés',
      regenerate: 'Obtenir de nouveaux codes de secours',
      regenerateDescription: 'Vos anciens codes de secours ne fonctionneront plus.',
      remaining: '{{count}} codes de secours restants',
      row: 'Une deuxième étape à la connexion',
      onWithCodes: 'Activée · {{count}} codes de secours restants',
    },
  },
  fileManagement: {
    deleteFile: 'Supprimer le fichier',
    confirm: 'Confirmer',
    retry: 'Réessayer',
    loadError: {
      description: 'Un problème est survenu. Vérifiez votre connexion et réessayez.',
    },
    moveToTrash: 'Mettre à la corbeille',
    moveToTrashCount: 'Mettre à la corbeille ({{count}})',
    appAccess: {
      title: 'Apps ayant accès',
      description:
        'Ces apps peuvent ouvrir ce fichier par elles-mêmes. Révoquez une app pour lui retirer cet accès.',
      empty: 'Aucune app ne peut ouvrir ce fichier par elle-même.',
      loadError: 'Impossible de charger les apps qui peuvent ouvrir ce fichier',
      via: {
        upload: 'A enregistré ce fichier pour vous',
        link: "Vous l'avez partagé",
      },
      revoke: 'Révoquer',
      confirm: {
        title: 'Révoquer {{name}} ?',
        message:
          "{{name}} ne pourra plus ouvrir ce fichier, et toute lecture lancée par l'app s'arrête maintenant.",
      },
      toasts: {
        revoked: '{{name}} ne peut plus ouvrir ce fichier',
        revokeFailed: "Impossible de révoquer l'accès de {{name}}",
      },
      a11y: {
        revoke: "Révoquer l'accès de {{name}} à ce fichier",
      },
    },
    trashView: {
      title: 'Corbeille',
      subtitle: 'Restaurez des fichiers ou supprimez-les définitivement',
      notice:
        'Les fichiers restent dans la corbeille jusqu’à ce que vous les restauriez ou les supprimiez, et ils comptent toujours dans votre stockage.',
      emptyTitle: 'La corbeille est vide',
      emptyDescription:
        'Les fichiers que vous mettez à la corbeille apparaissent ici. Vous pouvez les restaurer ou les supprimer définitivement.',
      trashedOn: 'Mis à la corbeille le {{date}}',
      deleteForever: 'Supprimer définitivement',
      loadError: 'Impossible de charger votre corbeille',
      a11y: {
        restore: 'Restaurer {{name}}',
        deleteForever: 'Supprimer définitivement {{name}}',
      },
    },
    a11y: {
      moveToTrash: 'Mettre {{name}} à la corbeille',
      deleteFile: 'Supprimer {{name}}',
      openTrash: 'Ouvrir la corbeille',
    },
    toasts: {
      movedToTrash: 'Mis à la corbeille. Vous pouvez le restaurer depuis la corbeille.',
      bulkMovedToTrash: '{{count}} fichier(s) mis à la corbeille',
      moveToTrashFailed: 'Impossible de mettre le fichier à la corbeille',
      restored: 'Fichier restauré',
      notInTrash: 'Ce fichier n’est plus dans la corbeille.',
      restoreFailed: 'Impossible de restaurer le fichier',
      deletedForever: 'Fichier supprimé définitivement',
      deleteSuccess: 'Fichier supprimé',
      deleteFailed: 'Impossible de supprimer le fichier',
      fileNotFound: 'Fichier introuvable. Il a peut-être déjà été supprimé.',
      noPermission: 'Vous n’avez pas l’autorisation de supprimer ce fichier.',
      bulkDeleteSuccess: '{{count}} fichier(s) supprimé(s)',
      bulkDeleteFailed: 'Échec de la suppression de {{count}} fichier(s)',
      bulkDeleteError: 'Impossible de supprimer les fichiers',
    },
    confirms: {
      deleteFile:
        'Voulez-vous vraiment supprimer « {{filename}} » ? Cette action est irréversible.',
      moveToTrash:
        'Mettre « {{filename}} » à la corbeille ? Il ne sera plus affiché nulle part, et vous pourrez le restaurer depuis la corbeille.',
      moveFilesToTrash:
        'Mettre {{count}} fichier(s) à la corbeille ? Ils ne seront plus affichés nulle part, et vous pourrez les restaurer depuis la corbeille.',
      deleteForever: 'Supprimer « {{filename}} » définitivement ? Cette action est irréversible.',
      deleteForeverInUse:
        '« {{filename}} » est encore utilisé à {{count}} endroit(s) dans vos applications. Le supprimer l’en retire aussi. Le supprimer définitivement ?',
    },
  },
  follow: {
    pending: 'Demandé',
    disabled: 'Désactivé ici',
    named: '{{label}} : {{name}}',
    verbs: {
      follow: {
        idle: 'Suivre',
        active: 'Abonné',
        everywhere: 'Ne plus suivre nulle part',
        undo: 'Cesse de suivre ce compte',
        undoNamed: 'Cesse de suivre {{name}}',
        checking: 'Vérification du suivi',
        checkingNamed: 'Vérification : suivez-vous {{name}} ?',
      },
      subscribe: {
        idle: "S'abonner",
        active: 'Abonné',
        everywhere: 'Se désabonner partout',
        undo: 'Résilie l’abonnement',
        undoNamed: 'Résilie l’abonnement à {{name}}',
        checking: 'Vérification de l’abonnement',
        checkingNamed: 'Vérification : êtes-vous abonné à {{name}} ?',
      },
      join: {
        idle: 'Rejoindre',
        active: 'Membre',
        everywhere: 'Quitter partout',
        undo: 'Quitte le groupe',
        undoNamed: 'Quitte {{name}}',
        checking: 'Vérification de l’adhésion',
        checkingNamed: 'Vérification : êtes-vous membre de {{name}} ?',
      },
      watch: {
        idle: 'Surveiller',
        active: 'Surveillé',
        everywhere: 'Ne plus surveiller nulle part',
        undo: 'Arrête de surveiller',
        undoNamed: 'Arrête de surveiller {{name}}',
        checking: 'Vérification de la surveillance',
        checkingNamed: 'Vérification : surveillez-vous {{name}} ?',
      },
    },
    all: {
      idle: 'Tout suivre',
      hint: 'Suit les {{count}} comptes',
      hintOne: 'Suit {{count}} compte',
      undoHint: 'Cesse de suivre les {{count}} comptes',
      undoHintOne: 'Cesse de suivre {{count}} compte',
    },
    menu: {
      forDuration: '{{label}} pendant {{duration}}',
      showIn: 'Afficher dans {{app}}',
      hideIn: 'Ne pas afficher dans {{app}}',
      thisApp: 'cette app',
      options: '{{label}} : options',
      optionsHint: 'Ouvre d’autres options',
    },
    durations: {
      day: '24 heures',
      threeDays: '72 heures',
      week: 'une semaine',
    },
    errors: {
      update: 'Impossible de mettre à jour le statut',
      read: 'Impossible de vérifier le statut',
      mode: 'Impossible de modifier le réglage de cette app',
      offline: 'Vous êtes hors ligne. Vérifiez votre connexion et réessayez.',
      signedOut: 'Reconnectez-vous pour continuer',
      forbidden: 'Cette app n’est pas autorisée à faire cela',
      notFound: 'Ce contenu n’est plus disponible',
      rateLimited: 'Trop de tentatives. Réessayez dans un instant.',
    },
  },
  editProfile: {
    items: {
      displayName: {
        invalidChars:
          'Utilisez uniquement des lettres, des espaces, des traits d’union, des apostrophes et des points',
        invalidTitle: "Utilisez du texte brut sans < ni > (jusqu'à 300 caractères)",
      },
    },
  },
  accounts: {
    create: {
      displayName: {
        invalidChars:
          'Utilisez uniquement des lettres, des espaces, des traits d’union, des apostrophes et des points',
        invalidTitle: "Utilisez du texte brut sans < ni > (jusqu'à 300 caractères)",
      },
    },
    accountCategory: {
      news: 'Actualités',
      politics: 'Politique',
      business: 'Entreprises',
      startup: 'Startups et entrepreneuriat',
      finance: 'Finance et investissement',
      crypto: 'Crypto et web3',
      marketplace: 'Petites annonces',
      retail: 'Commerce et e-commerce',
      real_estate: 'Immobilier',
      agency: 'Agence immobilière',
      landlord: 'Bailleur et gestion locative',
      cooperative: "Coopérative d'habitation",
      architecture: 'Architecture et construction',
      technology: 'Technologie',
      software: 'Logiciels et développement',
      ai: 'IA et apprentissage automatique',
      security: 'Sécurité et vie privée',
      automation: 'Automatisation et outils',
      science: 'Science et recherche',
      education: 'Éducation et formation',
      books: 'Livres et écriture',
      health: 'Santé et médecine',
      fitness: 'Forme et bien-être',
      sports: 'Sports',
      gaming: 'Jeux vidéo et esport',
      music: 'Musique',
      film: 'Cinéma et TV',
      podcast: 'Podcasts et audio',
      art: 'Art et design',
      photography: 'Photographie',
      comedy: 'Humour',
      food: 'Cuisine et boissons',
      travel: 'Voyages et lieux',
      fashion: 'Mode et beauté',
      home_garden: 'Maison et jardin',
      diy: 'Bricolage et création',
      automotive: 'Auto et moto',
      animals: 'Animaux',
      family: 'Famille et parentalité',
      nonprofit: 'Associations et caritatif',
      government: 'Administration et secteur public',
      community: 'Communauté locale',
      activism: 'Militantisme et plaidoyer',
      environment: 'Environnement et durabilité',
      religion: 'Religion et spiritualité',
      other: 'Autre',
    },
    members: {
      title: 'Membres',
    },
    settings: {
      title: 'Paramètres du compte',
      subtitle: 'Gérez le profil, les membres et les accès de ce compte.',
      save: 'Enregistrer les modifications',
      displayName: {
        label: "Nom d'affichage",
        invalidChars:
          'Utilisez uniquement des lettres, des espaces, des traits d’union, des apostrophes et des points',
        invalidTitle: "Utilisez du texte brut sans < ni > (jusqu'à 300 caractères)",
      },
      bio: {
        label: 'Bio (facultatif)',
      },
      picture: {
        change: "Changer l'image",
      },
      categories: {
        title: 'Catégories',
        footer: "La première catégorie est la principale, affichée sur le profil. Jusqu'à {{max}}.",
        primary: 'Principale',
        makePrimary: 'Définir comme principale',
        remove: 'Retirer {{category}}',
        add: 'Ajouter une catégorie',
        atCap: "Jusqu'à {{max}}. Retirez-en une pour en ajouter une autre.",
        unavailable: 'Catégorie indisponible',
      },
      sections: {
        access: 'Accès',
        dangerZone: 'Zone de danger',
      },
      members: {
        subtitle: 'Invitez des personnes et gérez les rôles',
      },
      archive: {
        title: 'Archiver le compte',
        subtitle: 'Désactiver ce compte',
        confirmTitle: 'Archiver le compte',
        confirmDescription:
          "Archiver ce compte ? Il sera désactivé et ses membres perdront l'accès.",
      },
      errors: {
        missingAccount: 'Aucun compte sélectionné.',
      },
      toasts: {
        saved: 'Compte mis à jour',
        saveFailed: 'Impossible de mettre à jour le compte',
        archived: 'Compte archivé',
        archiveFailed: "Impossible d'archiver le compte",
      },
    },
  },
  uploadQuality: {
    title: 'Qualité d’envoi',
    section: 'Qualité',
    standard: {
      title: 'Qualité standard',
      subtitle: 'Envoi plus rapide, fichiers plus légers',
    },
    hd: {
      title: 'Qualité HD',
      subtitle: 'Envoi plus lent, jusqu’à 6 fois plus lourd',
    },
    original: {
      title: 'Qualité d’origine',
      subtitle: 'Meilleure qualité disponible, l’envoi peut être plus long',
    },
    plus: 'Plus',
    badges: {
      sd: 'SD',
      hd: 'HD',
      max: 'MAX',
    },
    footer: {
      posts:
        'Choisissez la qualité par défaut des photos et vidéos que vous partagez dans vos publications.',
      chats:
        'Choisissez la qualité par défaut des photos et vidéos que vous envoyez dans les discussions.',
    },
    saveFailed: 'Impossible d’enregistrer la qualité d’envoi. Réessayez.',
  },
  productPlus: {
    subscribe: 'S’abonner',
    exploreOxyOne: 'Découvrir Oxy One',
    title: 'Payer avec Peable',
    taxInclusivePeriod: {
      month: 'Par mois, taxes incluses',
      year: 'Par an, taxes incluses',
    },
    taxInclusiveSuffix: {
      month: '/ mois, taxes incluses',
      year: '/ an, taxes incluses',
    },
    pricingUnavailable: 'Prix indisponible',
    comingSoon: 'Bientôt disponible',
    included: 'Vous avez déjà {{product}}.',
    cadenceMonth: 'Mensuel',
    cadenceYearShort: 'Annuel',
    cadenceYear: 'Annuel · économisez 20 %',
    cadenceLabel: 'Période de facturation',
    annualDiscount: 'Économisez 20 % avec la facturation annuelle.',
    signInRequired: 'Connectez-vous pour vous abonner ou vérifier si vous avez déjà {{product}}.',
    pending:
      'Le paiement est en attente. Fermer cette fenêtre n’annule pas un paiement déjà autorisé.',
    closed:
      'Ce paiement est clos. Fermez cette fenêtre et abonnez-vous à nouveau pour démarrer un nouveau paiement.',
    fulfilled: 'Oxy a confirmé cet abonnement. L’accès est géré par votre compte Oxy.',
    unavailable:
      'Nous préparons les abonnements {{product}}. Vous pourrez bientôt payer avec Peable ici.',
    notReady:
      'Nous préparons les abonnements {{product}}. Vous pourrez bientôt payer avec Peable ici.',
    unavailableInCountry:
      "Nous ne pouvons pas encore vendre au Royaume-Uni. Nous l'ouvrirons dès que notre enregistrement fiscal britannique sera terminé.",
    review:
      'Ce paiement doit être vérifié. Ne lancez pas d’autre paiement. Vérifiez votre compte avant de réessayer.',
    rateLimited:
      'Les paiements sont très sollicités en ce moment. Patientez un instant, puis continuez pour réessayer le même paiement.',
    providerUnavailable:
      'Le prestataire de paiement est temporairement indisponible. Réessayez dans quelques instants pour poursuivre le même paiement.',
    failed:
      'Impossible de confirmer l’état du paiement. Réessayez pour reprendre le même paiement.',
    monthlyPrice: '{{price}} / mois, taxes incluses',
    yearlyPrice: '{{price}} / an, taxes incluses',
    immediateStart:
      'J’accepte les {{terms}} et je veux commencer maintenant ; si je me rétracte dans les 14 jours, la partie non utilisée me sera remboursée.',
    termsLink: 'Conditions',
    oneTerms: "Conditions d'utilisation, section 25 (Oxy One)",
    signIn: 'Connectez-vous pour continuer',
    continue: 'Continuer vers le paiement',
    checkStatus: 'Vérifier l’état du paiement',
    billingCountryChoose: 'Choisir un pays',
    billingCountry: 'Pays de facturation',
    countrySearch: 'Rechercher un pays',
    noCountryMatches: 'Aucun résultat',
    checkout: {
      dueToday: 'Total à payer aujourd’hui',
      cardHint: 'Vous saisirez votre carte sur la page de paiement sécurisée de Peable.',
      cancelAnytime: 'Résiliable à tout moment dans {{settings}} → Plus',
    },
    settings: {
      firstRenewal: 'Premier renouvellement si vous vous abonnez aujourd’hui : {{date}}',
      cancel: 'Résilier l’abonnement',
      renews: 'Renouvellement le {{date}}',
      canceled: 'Résiliation programmée. Plus prend fin le {{date}}.',
      status: 'Le paiement nécessite votre attention.',
      noSubscription: 'Aucun abonnement Plus individuel.',
      loadFailed: 'Impossible de charger votre abonnement Plus.',
      cancelFailed: 'Impossible de résilier votre abonnement. Réessayez.',
      withdraw: 'Se rétracter du contrat ici',
      confirmWithdrawal: 'Confirmer la rétractation',
      withdrawalReceived: 'Rétractation reçue. Consultez votre e-mail pour l’accusé de réception.',
      withdrawalFailed: 'Impossible d’envoyer la rétractation. Réessayez.',
    },
  },
  tv: {
    profiles: {
      title: 'Qui regarde ?',
      add: 'Ajouter un profil',
      signOut: 'Déconnecter {{name}}',
      signOutTitle: 'Déconnecter {{name}} sur ce téléviseur ?',
    },
  },
};
export default dict;
