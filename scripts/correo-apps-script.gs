// Envío de los correos de las clases de ofirsegal.app desde la cuenta de Gmail de Ofir.
// 1. Entra a script.google.com con tu cuenta de Gmail, "Nuevo proyecto", y pega este archivo completo.
// 2. Configuración del proyecto (engrane) > Propiedades del script > Agregar: nombre SECRETO, valor: una clave larga
//    que inventes. La misma clave va en Railway como CORREO_SECRETO.
// 3. Elige la función "permisos" y oprime Ejecutar (una vez) para darle permiso de mandar correo.
// 4. Implementar > Nueva implementación > tipo "Aplicación web": Ejecutar como "Yo", Acceso "Cualquier persona".
//    Copia la URL (termina en /exec) y ponla en Railway como CORREO_WEBHOOK.
function doPost(e) {
  var salida = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var d = JSON.parse(e.postData.contents);
    var secreto = PropertiesService.getScriptProperties().getProperty('SECRETO');
    if (!secreto || d.secreto !== secreto) return salida({ ok: false, error: 'clave incorrecta' });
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
    GmailApp.sendEmail(para.join(','), String(d.asunto || '').slice(0, 250), d.texto || '', {
      htmlBody: d.html || undefined, attachments: adjuntos, name: 'Ofir Segal'
    });
    return salida({ ok: true, de: yo });
  } catch (err) {
    return salida({ ok: false, error: String(err).slice(0, 300) });
  }
}
// Para dar el permiso la primera vez: elige esta función y oprime "Ejecutar".
function permisos() { GmailApp.getAliases(); Session.getEffectiveUser().getEmail(); }
