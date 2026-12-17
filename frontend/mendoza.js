/* ============================================================
   Mendoza en datos: lo que se lee del texto completo de los fallos de
   Mendoza (backend/lib/mzaDatos.js), sin IA.
     - Plenarios de la Suprema Corte, con su doctrina y si sigue vigente.
     - Montos de indemnización por rubro, llevados a hoy con el IPC.
     - Cómo resuelve cada tribunal.
     - Y, en cada resultado de Mendoza, qué resolvió después otra instancia
       en la misma causa (mismo CUIJ).
   Usa el puente window.IVS de index.html (estado, esc, render).
   ============================================================ */
(function(){
  /* index.html vive dentro de su propia función: se llega a lo suyo por window.IVS */
  var estado={get api(){ var e=window.IVS&&window.IVS.estado(); return e?e.api:""; },
              get tab(){ var e=window.IVS&&window.IVS.estado(); return e?e.tab:""; }};
  function esc(t){ return window.IVS?window.IVS.esc(t):String(t==null?"":t).replace(/[&<>"']/g,function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
  function render(){ if(window.IVS) window.IVS.render(); }
  var MZ={sub:"plenarios",plen:null,montos:null,trib:null,fm:{rubro:"Daño moral",fuero:"",incMin:"",incMax:"",edadMin:"",edadMax:"",desde:"",tema:""},
          ft:{fuero:"",desde:"",tema:""},cargando:{},abiertoM:{}};
  window.MZ=MZ;
  var SUBS=[["plenarios","Plenarios de la Suprema Corte"],["montos","Montos de indemnización"],["tribunales","Cómo resuelve cada tribunal"]];
  var FUEROS=["Civil y comercial","Laboral","Penal","Familia","Contencioso administrativo","Tributario"];
  var RUBROS=["Daño moral","Incapacidad sobreviniente","Daño psicológico","Tratamiento psicológico","Lucro cesante","Gastos médicos y de traslado","Daño punitivo","Pérdida de chance","Privación de uso","Daño emergente","Valor vida"];

  function api(ruta,parametros){
    var q=Object.keys(parametros||{}).filter(function(k){ return parametros[k]!==""&&parametros[k]!=null; })
      .map(function(k){ return encodeURIComponent(k)+"="+encodeURIComponent(parametros[k]); }).join("&");
    return fetch(estado.api+"/mza/"+ruta+(q?"?"+q:"")).then(function(r){ return r.json(); });
  }
  var turno={};   // cada pedido lleva un número: si llega la respuesta de uno viejo (se siguió escribiendo), se descarta
  function cargar(cual){
    if(MZ.cargando[cual]&&MZ.cargando[cual].clave===clave(cual)) return;
    var n=(turno[cual]||0)+1; turno[cual]=n;
    MZ.cargando[cual]={clave:clave(cual)};
    var p=cual==="plenarios"?api("plenarios"):cual==="montos"?api("montos",MZ.fm):api("tribunales",MZ.ft);
    p.then(function(d){
      if(turno[cual]!==n) return;
      if(cual==="plenarios") MZ.plen=d.plenarios||[];
      else if(cual==="montos") MZ.montos=d;
      else { MZ.trib=d; if(d.fueros&&d.fueros.length) MZ.fuerosT=d.fueros; }
    })["catch"](function(){ if(turno[cual]!==n) return; if(cual==="plenarios") MZ.plen=[]; else if(cual==="montos") MZ.montos={filas:[]}; else MZ.trib={filas:[]}; })
      .then(function(){ if(turno[cual]!==n) return; MZ.cargando[cual]=0; if(estado.tab==="datos") render(); });
  }
  function clave(cual){ return cual==="montos"?JSON.stringify(MZ.fm):cual==="tribunales"?JSON.stringify(MZ.ft):"p"; }
  function notaTexto(d,tema){ return d&&d.enTexto?'<p class="mz-nota mz-nota--arriba">Las carátulas casi nunca dicen «'+esc(tema)+'», así que se buscó también en el texto completo de cada fallo.</p>':''; }
  /* Si una búsqueda no trae nada, en vez de un aviso seco se ofrecen búsquedas que sí tienen sentencias. */
  function sugerencias(tipo,texto,palabras){
    return '<div class="mz-nada"><p>'+texto+'</p><div class="mz-sug">'+palabras.map(function(w){
      return '<button type="button" class="mini" data-act="mz-tema" data-k="'+tipo+'" data-v="'+esc(w[1])+'">'+esc(w[0])+'</button>';
    }).join("")+'</div></div>';
  }
  var pesos=function(n){ return n==null?"":"$ "+Math.round(n).toLocaleString("es-AR"); };
  var fecha=function(iso){ var m=/^(\d{4})-(\d{2})-(\d{2})/.exec(iso||""); return m?m[3]+"/"+m[2]+"/"+m[1]:""; };
  var pct=function(a,n){ return n?Math.round(a*100/n):0; };
  function tribCorto(t){
    return String(t||"").replace(/\s*-\s*PRIMERA CIRCUNSCRIPCION/i,"").replace(/\s*-\s*SEGUNDA CIRCUNSCRIPCION/i," (2.ª circ.)")
      .replace(/\s*-\s*TERCERA CIRCUNSCRIPCION/i," (3.ª circ.)").replace(/\s*-\s*CUARTA CIRCUNSCRIPCION/i," (4.ª circ.)")
      .toLowerCase().replace(/(^|[\s(·-])([a-záéíóúñ])/g,function(m,a,b){ return a+b.toUpperCase(); })
      .replace(/\b(En|Lo|De|Del|Y)\b/g,function(w){ return w.toLowerCase(); });
  }
  function abrir(url,texto){
    return url?'<button type="button" class="mini" data-act="traer-indice-fallo" data-fuente="mendoza" data-url="'+esc(url)+'">'+esc(texto||"Abrir en el Lector")+'</button>':"";
  }
  function selector(){
    return '<div class="calc-sel" role="tablist">'+SUBS.map(function(s){
      return '<button type="button" role="tab" class="calc-sel__b" data-act="mz-sub" data-k="'+s[0]+'" aria-selected="'+(MZ.sub===s[0])+'">'+esc(s[1])+'</button>';
    }).join("")+'</div>';
  }
  function opciones(lista,actual,vacio){
    return (vacio!=null?'<option value="">'+esc(vacio)+'</option>':'')+lista.map(function(x){ return '<option'+(x===actual?' selected':'')+'>'+esc(x)+'</option>'; }).join("");
  }

  /* ---------- plenarios ---------- */
  /* Carátula del expediente, en plenarios y montos (toda en mayúsculas, con números de causa y la vía del recurso) → nombre corto y legible. */
  function nombrePlenario(t){
    t=String(t||"").replace(/\s+/g," ").trim()
      .replace(/^PIEZA SEPARADA EN AUTOS N\W*\s*[\d\-\/]+\s*/i,"")
      .replace(/\s*\((?:[\d\-\/.]+)\)\s*/g," ")
      .replace(/\b(EN\s+J(?:UICIO)?\W*)\s*(?:N\W*\s*)?[\d][\d\-\/.]*\s*/gi,"$1 ")
      .replace(/\bN\W\s*[\d][\d\-\/.]*\s*/g,"")
      .replace(/\s*DIGITAL\s*-\s*/gi," ")
      .replace(/\s+P\/\s*(RECURSO|PLENARIO|INC\.?|ACCION|ACCIÓN)\b.*$/i,"")
      .replace(/\.+$/,"").replace(/\s+/g," ").trim();
    var rep=/^(.{8,}?)\s+EN\s+J\W*\s+(.*)$/i.exec(t);   // «X en j° X c/ Y» → «X c/ Y»
    if(rep&&rep[2].toUpperCase().indexOf(rep[1].toUpperCase())===0) t=rep[2];
    var letras=t.replace(/[^A-Za-zÁÉÍÓÚÑÜáéíóúñü]/g,"");
    if(letras&&letras===letras.toUpperCase()){
      var chicas={de:1,del:1,la:1,las:1,los:1,el:1,y:1,e:1,en:1,por:1,p:1,c:1,s:1,a:1,j:1,"j°":1,"ots.":1,ots:1,otros:1,otro:1,sobre:1,con:1,o:1,al:1};
      t=t.toLowerCase().split(" ").map(function(w,i){
        if(i&&chicas[w.replace(/[\/,]+$/,"")]) return w;
        if(/^(s\.?a\.?|s\.r\.l\.|sa|srl|art|tma|osep|dge|apdh|a\.p\.d\.h\.)[,.)]*$/.test(w.replace(/^\(/,""))) return w.toUpperCase();
        return w.replace(/^([^a-záéíóúñü]*)([a-záéíóúñü])/,function(m,a,b){ return a+b.toUpperCase(); });
      }).join(" ");
    }
    return t.length>150?t.slice(0,150).replace(/\s+\S*$/,"")+"…":t;
  }
  function vistaPlenarios(){
    if(MZ.plen===null){ cargar("plenarios"); return '<div class="mz-espera"></div>'; }
    var vig=MZ.plen.filter(function(p){ return p.vigente!==false; }), viejos=MZ.plen.filter(function(p){ return p.vigente===false; });
    var tarjeta=function(p){
      return '<article class="mz-plen'+(p.vigente===false?' mz-plen--viejo':'')+'">'+
        '<div class="mz-plen-m">'+esc(fecha(p.iso))+(p.tema?' · '+esc(p.tema):'')+(p.votos?' · votación '+esc(p.votos):'')+
          (p.vigente===true?' · <span class="mz-ok">Vigente</span>':p.vigente===false?' · <span class="mz-no">Reemplazado'+(p.reemplazadoPor?' por «'+esc(p.reemplazadoPor)+'»':'')+'</span>':'')+'</div>'+
        '<h3 class="mz-plen-t">'+esc(p.nombre||nombrePlenario(p.caratula))+'</h3>'+
        (p.pregunta?'<p class="mz-plen-q">'+esc(p.pregunta)+'</p>':'')+
        (p.doctrina?'<blockquote class="mz-plen-d">'+esc(p.doctrina)+'</blockquote>':
          (!p.nombre?'<p class="mz-plen-n">La respuesta que fijó la Corte está en la parte resolutiva del plenario.</p>':''))+
        (p.nota?'<p class="mz-plen-n">'+esc(p.nota)+'</p>':'')+
        '<div class="f-acc">'+abrir(p.url,"Leer el plenario")+'</div></article>';
    };
    return '<p class="mz-intro">La doctrina que fija la Suprema Corte en pleno es obligatoria para todos los tribunales de la provincia (art. 151 del Código Procesal Civil, Comercial y Tributario) hasta que la propia Corte la cambie. Acá están los plenarios con la doctrina que fijaron y, cuando fue reemplazada, por cuál.</p>'+
      '<div class="mz-plenes">'+vig.map(tarjeta).join("")+'</div>'+
      (viejos.length?'<h3 class="mz-sub2">Doctrina reemplazada</h3><div class="mz-plenes">'+viejos.map(tarjeta).join("")+'</div>':'');
  }

  /* ---------- montos ---------- */
  function vistaMontos(){
    var f=MZ.fm;
    var caja=function(k,ph,et){ return '<input type="text" inputmode="numeric" data-mzm="'+k+'" value="'+esc(f[k])+'" placeholder="'+esc(ph)+'" aria-label="'+esc(et)+'">'; };
    var rango=function(et,k1,ph1,k2,ph2){ return '<div class="campo mz-c mz-c--rango"><span>'+et+'</span><div class="mz-rango">'+caja(k1,ph1||"desde",et+" desde")+'<i>a</i>'+caja(k2,ph2||"hasta",et+" hasta")+'</div></div>'; };
    var campo=function(k,et,ph,ancho){ return '<label class="campo mz-c'+(ancho?' mz-c--'+ancho:'')+'"><span>'+et+'</span><input type="text" inputmode="numeric" data-mzm="'+k+'" value="'+esc(f[k])+'" placeholder="'+esc(ph)+'"></label>'; };
    var h='<p class="mz-intro">Lo que otorgaron los tribunales de Mendoza en cada rubro, sacado del texto de las sentencias desde 2017. Cada monto se lleva a hoy con el índice de precios al consumidor del INDEC, desde el mes de la sentencia. Abra cada fila para ver la frase del fallo de donde sale el número: a veces es el monto que fijó la instancia anterior y que esa sentencia confirma o modifica, y la frase lo aclara.</p>'+
      '<div class="mz-filtros">'+
        '<div class="mz-ff">'+
          '<label class="campo mz-c mz-c--ancho"><span>Rubro</span><select data-mzm="rubro">'+opciones(RUBROS,f.rubro)+'</select></label>'+
          '<label class="campo mz-c"><span>Fuero</span><select data-mzm="fuero">'+opciones(["Civil y comercial","Laboral"],f.fuero,"Todos")+'</select></label>'+
          campo("desde","Desde el año","2017")+
        '</div><div class="mz-ff">'+
          rango("Incapacidad (%)","incMin","0","incMax","100")+
          rango("Edad de la víctima","edadMin","","edadMax","")+
          '<label class="campo mz-c mz-c--ancho"><span>Palabra en la carátula</span><input type="text" data-mzm="tema" value="'+esc(f.tema)+'" placeholder="accidente de tránsito, mala praxis, ART…"></label>'+
        '</div>'+
      '</div>';
    if(MZ.montos===null){ cargar("montos"); return h+'<div class="mz-espera"></div>'; }
    var d=MZ.montos, filas=d.filas||[];
    h+=notaTexto(d,f.tema);
    if(d.resumen) h+='<div class="mz-resumen">'+
      '<div><span>Valor del medio (mediana)</span><b>'+pesos(d.resumen.mediana)+'</b></div>'+
      '<div><span>La mitad de los casos, entre</span><b>'+pesos(d.resumen.p25)+' y '+pesos(d.resumen.p75)+'</b></div>'+
      '<div><span>Sentencias</span><b>'+d.resumen.n.toLocaleString("es-AR")+'</b></div>'+
      '<p>Montos a valores de '+esc(mesNombre(d.ipcHasta))+'.</p></div>';
    if(!filas.length) return h+sugerencias("mzm",'En '+esc(String(f.rubro||"este rubro").toLowerCase())+(f.tema?' con «'+esc(f.tema)+'»':'')+(f.fuero?' en el fuero '+esc(f.fuero.toLowerCase()):'')+' todavía no hay montos leídos de las sentencias. Estas búsquedas sí tienen:',
      [["Accidente de tránsito","tránsito"],["Daños y perjuicios","daños"],["ART","ART"],["Mala praxis","mala praxis"],["Sin palabra",""]]);
    h+='<div class="mz-tabla" role="table"><div class="mz-fila mz-cab" role="row"><span>Fecha</span><span>Causa y tribunal</span><span>Incap.</span><span>Edad</span><span>En la sentencia</span><span>Hoy</span></div>'+
      filas.map(function(x,i){
        var ab=MZ.abiertoM[x.ide+x.rubro];
        return '<div class="mz-fila'+(ab?' abierta':'')+'" role="row" data-act="mz-fila" data-k="'+esc(x.ide+x.rubro)+'" tabindex="0">'+
          '<span>'+esc(fecha(x.iso))+'</span><span><b>'+esc(nombrePlenario(x.caratula))+'</b><i>'+esc(tribCorto(x.tribunal))+'</i></span>'+
          '<span>'+(x.incapacidad!=null?esc(String(x.incapacidad).replace(".",","))+' %':'')+'</span><span>'+(x.edad||'')+'</span>'+
          '<span>'+pesos(x.monto)+'</span><span><b>'+pesos(x.montoHoy)+'</b></span>'+
          (ab?'<div class="mz-ctx">«'+esc(x.contexto||"")+'»<div class="f-acc">'+abrir(x.url,"Leer la sentencia")+'</div></div>':'')+
        '</div>';
      }).join("")+'</div>'+
      (d.total>filas.length?'<p class="mz-nota">Se muestran las '+filas.length+' sentencias más recientes de '+d.total.toLocaleString("es-AR")+'; el resumen de arriba las cuenta a todas.</p>':'');
    return h+'<p class="mz-nota">Los montos salen del texto de cada sentencia con reglas automáticas: antes de usarlos, confírmelos en el fallo con «Leer la sentencia».</p>';
  }
  function mesNombre(m){
    var x=/^(\d{4})-(\d{2})/.exec(m||""); if(!x) return "hoy";
    return ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"][Number(x[2])-1]+" de "+x[1];
  }

  /* ---------- tribunales ---------- */
  /* Las sentencias detrás de un porcentaje: pestañas por resultado, qué resolvió cada una y el botón para leerla. */
  var ROTULO={admite:"Hizo lugar",parcial:"En parte",rechaza:"Rechazó"};
  function panelSentencias(x){
    var v=MZ.verT, cant={admite:x.admite,parcial:x.parcial,rechaza:x.rechaza};
    var h='<div class="mz-sent"><div class="mz-sent-tabs" role="tablist">'+["admite","parcial","rechaza"].map(function(r){
      return '<button type="button" role="tab" aria-selected="'+(v.resultado===r)+'" class="mz-st'+(v.resultado===r?' on':'')+'" data-act="mz-ver" data-i="'+MZ.trib.filas.indexOf(x)+'" data-r="'+r+'"><i class="mz-sw '+({admite:"mz-sw--a",parcial:"mz-sw--p",rechaza:"mz-sw--r"})[r]+'"></i>'+ROTULO[r]+' <b>'+cant[r].toLocaleString("es-AR")+'</b></button>';
    }).join("")+'</div>';
    if(!v.filas){ cargarSentencias(); return h+'<div class="mz-espera"></div></div>'; }
    if(!v.filas.length) return h+'<p class="mz-nota">'+esc(tribCorto(x.tribunal))+' no tiene sentencias leídas con «'+esc(ROTULO[v.resultado].toLowerCase())+'» para estos filtros.</p></div>';
    h+='<ol class="mz-sl">'+v.filas.map(function(s){
      return '<li><div class="mz-sl-cab"><span class="mz-sl-f">'+fecha(s.iso)+'</span>'+
        '<span class="mz-sl-t">'+(s.sobre==="demanda"?"Demanda":"Recurso")+'</span>'+(s.disidencia?'<span class="mz-sl-t mz-sl-t--dis">Con disidencia</span>':'')+'</div>'+
        '<b class="mz-sl-c">'+esc(nombrePlenario(s.caratula))+'</b>'+
        (s.resuelve?'<p class="mz-sl-r"><span>Resolvió:</span> '+esc(s.resuelve)+'</p>':'')+
        '<div class="f-acc">'+abrir(s.url,"Leer la sentencia")+'</div></li>';
    }).join("")+'</ol>';
    if(v.filas.length<v.total) h+='<button type="button" class="mini mz-mas" data-act="mz-mas">'+(v.cargando?'Cargando…':'Ver más ('+(v.total-v.filas.length).toLocaleString("es-AR")+' restantes)')+'</button>';
    return h+'</div>';
  }
  function fecha(iso){ return iso?String(iso).slice(8,10)+"/"+String(iso).slice(5,7)+"/"+String(iso).slice(0,4):""; }
  function cargarSentencias(mas){
    var v=MZ.verT; if(!v||v.cargando) return;
    v.cargando=true;
    var pedido=v, pag=mas?Math.floor((v.filas||[]).length/40):0;
    api("sentencias",{tribunal:v.tribunal,resultado:v.resultado,fuero:MZ.ft.fuero,desde:MZ.ft.desde,tema:MZ.ft.tema,pagina:pag||""}).then(function(d){
      if(MZ.verT!==pedido) return;
      pedido.total=d.total||0; pedido.filas=(mas?(pedido.filas||[]):[]).concat(d.filas||[]);
    })["catch"](function(){ if(MZ.verT===pedido&&!pedido.filas) pedido.filas=[]; })
      .then(function(){ pedido.cargando=false; if(MZ.verT===pedido&&estado.tab==="datos") render(); });
  }

  function vistaTribunales(){
    var f=MZ.ft;
    var h='<p class="mz-intro">De cada sentencia se lee la parte resolutiva: si se hizo lugar, en parte o se rechazó el recurso o la demanda, y si algún juez votó en disidencia. Elija el fuero y, si quiere, una palabra de la carátula para ver un tipo de causa (despido, ART, daños, amparo…). Toque un porcentaje para ver las sentencias que lo forman.</p>'+
      '<div class="mz-filtros">'+
        '<label class="campo mz-c"><span>Fuero</span><select data-mzt="fuero">'+opciones(MZ.fuerosT||FUEROS,f.fuero,"Todos")+'</select></label>'+
        '<label class="campo mz-c"><span>Desde el año</span><input type="text" inputmode="numeric" data-mzt="desde" value="'+esc(f.desde)+'" placeholder="2015"></label>'+
        '<label class="campo mz-c mz-c--ancho"><span>Palabra en la carátula</span><input type="text" data-mzt="tema" value="'+esc(f.tema)+'" placeholder="despido, ART, daños, amparo…"></label>'+
      '</div>';
    if(MZ.trib===null){ cargar("tribunales"); return h+'<div class="mz-espera"></div>'; }
    var filas=MZ.trib.filas||[];
    if(!filas.length) return h+sugerencias("mzt",(f.tema?'Con «'+esc(f.tema)+'»'+(f.fuero?' en el fuero '+esc(f.fuero.toLowerCase()):'')+' todavía no hay sentencias leídas en ningún tribunal.':'Con esos datos todavía no hay sentencias leídas en ningún tribunal.')+' Estas búsquedas sí tienen:',
      [["Despido","despido"],["ART","ART"],["Daños y perjuicios","daños"],["Accidente de tránsito","tránsito"],["Amparo","amparo"],["Mala praxis","mala praxis"],["Desalojo","desalojo"]]);
    h+=notaTexto(MZ.trib,f.tema);
    h+='<div class="mz-ley"><span><i class="mz-sw mz-sw--a"></i>Hizo lugar</span><span><i class="mz-sw mz-sw--p"></i>En parte</span><span><i class="mz-sw mz-sw--r"></i>Rechazó</span></div>'+
      '<div class="mz-trib">'+filas.map(function(x,i){
        var n=x.admite+x.parcial+x.rechaza, abierto=MZ.verT&&MZ.verT.tribunal===x.tribunal;
        var boton=function(r,cant,clase){ return '<button type="button" class="mz-pb '+clase+(abierto&&MZ.verT.resultado===r?' on':'')+'" data-act="mz-ver" data-i="'+i+'" data-r="'+r+'" title="Ver las '+cant+' sentencias">'+pct(cant,n)+' %</button>'; };
        return '<div class="mz-tr'+(x.n<15?' mz-tr--pocos':'')+(abierto?' mz-tr--abierto':'')+'"><div class="mz-tr-n"><b>'+esc(tribCorto(x.tribunal))+'</b><span>'+x.n.toLocaleString("es-AR")+' sentencias · '+x.desde+'–'+x.hasta+(x.disidencias?' · '+pct(x.disidencias,x.n)+' % con disidencia':'')+(x.n<15?' · pocas sentencias, tómelo como orientativo':'')+'</span></div>'+
          '<div class="mz-barra" title="Hizo lugar '+pct(x.admite,n)+' % · En parte '+pct(x.parcial,n)+' % · Rechazó '+pct(x.rechaza,n)+' %">'+
            '<i class="mz-sw--a" style="width:'+pct(x.admite,n)+'%"></i><i class="mz-sw--p" style="width:'+pct(x.parcial,n)+'%"></i><i class="mz-sw--r" style="width:'+pct(x.rechaza,n)+'%"></i></div>'+
          '<div class="mz-tr-p">'+boton("admite",x.admite,"mz-sw--a")+boton("parcial",x.parcial,"mz-sw--p")+boton("rechaza",x.rechaza,"mz-sw--r")+'</div>'+
          '<button type="button" class="mz-tr-ver" data-act="mz-ver" data-i="'+i+'" data-r="'+(abierto?'':'admite')+'">'+(abierto?'Cerrar':'Ver las sentencias')+'</button></div>'+
          (abierto?panelSentencias(x):'');
      }).join("")+'</div>'+
      '<p class="mz-nota">En la Suprema Corte y en las Cámaras de apelaciones, «hizo lugar» se refiere al recurso; en las Cámaras del Trabajo, que juzgan en única instancia, a la demanda. Las cifras salen de leer el texto de cada sentencia con reglas automáticas.</p>';
    return h;
  }

  window.vistaDatos=function(){
    var cuerpo=MZ.sub==="montos"?vistaMontos():MZ.sub==="tribunales"?vistaTribunales():vistaPlenarios();
    return '<div class="aviso"><span class="av-tit">Mendoza en datos</span>Lo que dicen los propios fallos de los tribunales de Mendoza, leído en su texto completo: la doctrina plenaria de la Suprema Corte, cuánto se otorga en cada rubro de indemnización y cómo resuelve cada tribunal.</div>'+
      selector()+'<div class="mz">'+cuerpo+'</div>';
  };

  /* ---------- qué pasó después (en los resultados de Mendoza) ---------- */
  var desp={}, pedidos={}, cola=[], temporizador=null;
  window.mzDespuesHTML=function(slug,r){
    if(slug!=="mendoza"||!r||!r.id||!estado.api) return "";
    if(desp.hasOwnProperty(r.id)){
      var l=desp[r.id]; if(!l||!l.length) return "";
      return '<div class="mz-desp">'+l.map(function(x){
        var quien=x.instancia===3?"la Suprema Corte":"la Cámara";
        return '<span class="mz-desp-t">Después, '+esc(quien)+' '+esc(x.texto||"resolvió")+' ('+esc(fecha(x.fecha))+').</span>'+abrir(x.url,"Leer esa sentencia");
      }).join("")+'</div>';
    }
    if(!pedidos[r.id]){ pedidos[r.id]=1; cola.push(r.id); clearTimeout(temporizador); temporizador=setTimeout(pedirDespues,250); }
    return "";
  };
  function pedirDespues(){
    var ids=cola.splice(0,60);
    if(!ids.length) return;
    api("despues",{ids:ids.join(",")}).then(function(d){
      var hay=false;
      ids.forEach(function(id){ desp[id]=(d.despues||{})[id]||null; if(desp[id]) hay=true; });
      if(hay) render();
    })["catch"](function(){ ids.forEach(function(id){ desp[id]=null; }); });
    if(cola.length) temporizador=setTimeout(pedirDespues,250);
  }

  /* ---------- eventos ---------- */
  document.addEventListener("click",function(ev){
    var b=ev.target.closest&&ev.target.closest("[data-act]"); if(!b) return;
    var act=b.getAttribute("data-act");
    if(act==="mz-sub"){ MZ.sub=b.getAttribute("data-k"); render(); }
    else if(act==="mz-tema"){ var v=b.getAttribute("data-v"); if(b.getAttribute("data-k")==="mzm"){ MZ.fm.tema=v; MZ.fm.fuero=""; MZ.montos=null; } else { MZ.ft.tema=v; MZ.ft.fuero=""; MZ.trib=null; MZ.verT=null; } render(); }
    else if(act==="mz-ver"){
      var x=(MZ.trib&&MZ.trib.filas||[])[+b.getAttribute("data-i")], r=b.getAttribute("data-r");
      if(!x) return;
      if(!r||(MZ.verT&&MZ.verT.tribunal===x.tribunal&&MZ.verT.resultado===r&&b.classList.contains("mz-pb"))) MZ.verT=null;
      else MZ.verT={tribunal:x.tribunal,resultado:r,filas:null,total:0};
      render();
    }
    else if(act==="mz-mas"){ cargarSentencias(true); render(); }
    else if(act==="mz-fila"&&!ev.target.closest("button,a")){ var k=b.getAttribute("data-k"); MZ.abiertoM[k]=!MZ.abiertoM[k]; render(); }
  });
  var espera=null;
  function cambio(ev){
    var t=ev.target, km=t.getAttribute&&t.getAttribute("data-mzm"), kt=t.getAttribute&&t.getAttribute("data-mzt");
    if(!km&&!kt) return;
    if(km) MZ.fm[km]=t.value; else MZ.ft[kt]=t.value;
    clearTimeout(espera);
    espera=setTimeout(function(){
      if(km){ MZ.montos=null; cargar("montos"); } else { MZ.trib=null; MZ.verT=null; cargar("tribunales"); }
      var id=t.getAttribute("data-mzm")?'[data-mzm="'+km+'"]':'[data-mzt="'+kt+'"]', pos=t.selectionStart;
      render();
      var n=document.querySelector(id); if(n&&n.tagName==="INPUT"){ n.focus(); try{ n.setSelectionRange(pos,pos); }catch(e){} }
    },t.tagName==="SELECT"?0:450);
  }
  document.addEventListener("input",cambio);
  document.addEventListener("change",function(ev){ if(ev.target.tagName==="SELECT") cambio(ev); });
})();
