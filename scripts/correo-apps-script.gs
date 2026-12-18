// Envío de los correos de las clases de ofirsegal.app desde la cuenta de Gmail de Ofir.
// Railway (plan Hobby) no deja mandar por SMTP, así que el sitio le pide a este script que mande el correo.
// 1. En script.google.com, con tu cuenta de Gmail: "Nuevo proyecto", y pega este archivo completo.
// 2. Implementar > Nueva implementación > tipo "Aplicación web": Ejecutar como "Yo", Acceso "Cualquier persona".
//    Google pide permiso para mandar correo desde tu cuenta: acéptalo.
// 3. Copia la URL (termina en /exec) y ponla en Railway como CORREO_WEBHOOK.
// 4. En ofirsegal.app > Admin > Correos, pulsa "Mandarme una prueba". Esa primera llamada deja guardada la clave
//    del sitio en este script; desde entonces solo el sitio puede usarlo. Nadie tiene que teclear ninguna clave.
//    Si algún día cambias de sitio o se pierde la clave, ejecuta aquí "olvidarClave" y vuelve a mandar la prueba.
function doPost(e) {
  var salida = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    lock.waitLock(20000);
    var secreto = props.getProperty('SECRETO');
    if (!secreto) {
      if (!d.secreto || String(d.secreto).length < 32) return salida({ ok: false, error: 'clave inválida' });
      props.setProperty('SECRETO', String(d.secreto)); secreto = String(d.secreto);
    }
    lock.releaseLock();
    if (d.secreto !== secreto) return salida({ ok: false, error: 'clave incorrecta' });
    var yo = Session.getEffectiveUser().getEmail();
    // La prueba del admin va solo a la cuenta dueña del script.
    var para = d.prueba ? [yo] : (d.para || []);
    if (!para.length || para.length > 50) return salida({ ok: false, error: 'sin destinatarios' });
    for (var i = 0; i < para.length; i++) {
      if (!/^[^\s@<>,;"']+@[^\s@<>,;"']+\.[a-z]{2,}$/i.test(String(para[i]))) return salida({ ok: false, error: 'correo inválido: ' + para[i] });
    }
    var adjuntos = (d.adjuntos || []).map(function (a) {
      return Utilities.newBlob(Utilities.base64Decode(a.base64), a.tipo || 'application/octet-stream', a.nombre || 'archivo');
    });
    // Imágenes en línea del diseño (el ícono PDF de los botones, cid:att0).
    var imagenes = {};
    (d.imagenes || []).forEach(function (im) {
      if (/^[A-Za-z0-9_]{1,20}$/.test(String(im.cid))) imagenes[im.cid] = Utilities.newBlob(Utilities.base64Decode(im.base64), im.tipo || 'image/png', im.nombre || im.cid);
    });
    GmailApp.sendEmail(para.join(','), String(d.asunto || '').slice(0, 250), d.texto || '', {
      htmlBody: d.html || undefined, attachments: adjuntos, inlineImages: imagenes, name: 'Ofir Segal'
    });
    return salida({ ok: true, de: yo });
  } catch (err) {
    try { lock.releaseLock(); } catch (x) {}
    return salida({ ok: false, error: String(err).slice(0, 300) });
  }
}
// Para que el sitio vuelva a registrar su clave (por ejemplo, si se borró el volumen del sitio).
function olvidarClave() { PropertiesService.getScriptProperties().deleteProperty('SECRETO'); }
// Para dar el permiso de Gmail a mano si hiciera falta.
function permisos() { GmailApp.getAliases(); Session.getEffectiveUser().getEmail(); }
