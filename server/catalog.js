// Catálogo de categorías e ideas. Añade ideas libremente: la UI las muestra automáticamente.
const I = (id, title, desc, min, tags) => ({ id, title, desc, minutes: min, tags });

export const categories = [
  { id: 'historia', icon: 'landmark', color: '#f59e0b', name: 'Historia', desc: 'Épocas, imperios y momentos que cambiaron el mundo.', ideas: [
    I('h1', 'Una panadería en los años 50 y una masa que no subió', 'Un día en un obrador familiar de posguerra y el pequeño desastre que lo cambió todo.', 8, ['Años 50', 'Vida cotidiana']),
    I('h2', '¿Cómo la publicidad de los 50 enseñó a desear?', 'Carteles, radio y televisión: así nació el consumidor moderno.', 10, ['Publicidad', 'Sociedad']),
    I('h3', 'El mensaje que viajó bajo el mar para llegar en un segundo', 'La epopeya del primer cable telegráfico transatlántico.', 12, ['Inventos', 'Siglo XIX']),
    I('h4', 'Un día en la vida de un legionario romano', 'Marchas, campamentos y disciplina en la frontera del imperio.', 10, ['Roma', 'Vida cotidiana']),
    I('h5', 'La biblioteca de Alejandría: lo que realmente se perdió', 'Mito y realidad del mayor centro de saber de la Antigüedad.', 12, ['Antigüedad', 'Misterio']),
    I('h6', 'Cómo se construyó una catedral sin grúas', 'Andamios, poleas y generaciones enteras trabajando en una obra.', 9, ['Edad Media', 'Ingeniería']),
    I('h7', 'La noche en que se apagó Nueva York (1977)', '25 horas de apagón que mostraron lo mejor y lo peor de una ciudad.', 8, ['Siglo XX', 'Ciudades']),
    I('h8', 'La ruta de la seda contada por una caravana', 'Meses de viaje, mercancías y culturas que se cruzaban.', 11, ['Comercio', 'Asia']),
  ]},
  { id: 'misterios', icon: 'search', color: '#8b5cf6', name: 'Misterios y casos reales', desc: 'Enigmas sin resolver y casos que dieron que hablar.', ideas: [
    I('m1', 'El barco que apareció sin tripulación', 'La historia del Mary Celeste y las teorías que intentan explicarla.', 10, ['Mar', 'Sin resolver']),
    I('m2', 'La desaparición del vuelo 19', 'Cinco aviones, un instructor y el origen de la leyenda del Triángulo.', 12, ['Aviación', 'Leyenda']),
    I('m3', 'El manuscrito Voynich: el libro que nadie puede leer', 'Plantas imposibles, un alfabeto desconocido y siglos de intentos.', 10, ['Códigos', 'Libros']),
    I('m4', 'El faro de las islas Flannan', 'Tres fareros desaparecen y dejan la cena servida.', 9, ['Escocia', 'Sin resolver']),
    I('m5', 'El robo del siglo en Amberes', 'Cómo vaciaron la cámara acorazada más segura del mundo.', 14, ['Atracos', 'Caso real']),
    I('m6', 'Las luces de Hessdalen', 'Un valle noruego donde aparecen luces que la ciencia aún estudia.', 8, ['Fenómenos', 'Ciencia']),
    I('m7', 'El hombre de Somerton', 'Un cuerpo en una playa, un código y una nota que decía «terminado».', 12, ['Australia', 'Códigos']),
    I('m8', 'La ciudad que se perdió en la selva', 'Exploradores, mapas y la búsqueda de una civilización olvidada.', 11, ['Exploración', 'Arqueología']),
  ]},
  { id: 'ciencia', icon: 'atom', color: '#06b6d4', name: 'Ciencia y tecnología', desc: 'Cómo funcionan las cosas y hacia dónde vamos.', ideas: [
    I('c1', 'Si la Luna desapareciera esta noche, esto pasaría', 'Mareas, noches, clima y vida: un experimento mental paso a paso.', 9, ['Espacio', '¿Y si…?']),
    I('c2', 'Puentes colgantes: cómo sostienen el peso y por qué el viento los pone a prueba', 'Cables, torres y la lección del puente de Tacoma.', 10, ['Ingeniería', 'Física']),
    I('c3', 'Cómo se hacían los videojuegos de los años 80', 'Píxeles contados, memoria mínima y trucos geniales.', 11, ['Videojuegos', 'Retro']),
    I('c4', 'Un martes cualquiera en la ciudad del 2080', 'Transporte, trabajo y hogar en una ciudad del futuro cercano.', 8, ['Futuro', 'Ciudades']),
    I('c5', 'Qué pasa dentro de un chip cuando pulsas una tecla', 'Del dedo al píxel en millonésimas de segundo.', 9, ['Electrónica', 'Explicación']),
    I('c6', 'Cómo funciona el GPS (y por qué necesita a Einstein)', 'Satélites, relojes atómicos y relatividad en tu bolsillo.', 10, ['Física', 'Tecnología']),
    I('c7', 'El viaje de un rayo de luz desde el Sol hasta tus ojos', 'Ocho minutos de viaje y miles de años atrapado en el núcleo.', 8, ['Espacio', 'Luz']),
    I('c8', 'Cómo se fabrica una vacuna', 'Del laboratorio al brazo: fases, pruebas y logística.', 12, ['Medicina', 'Proceso']),
  ]},
  { id: 'dinero', icon: 'coins', color: '#22c55e', name: 'Dinero y negocios', desc: 'Finanzas, empresas e ideas que mueven la economía.', ideas: [
    I('d1', 'Interés compuesto: la moneda que gana sobre lo ganado', 'La fuerza más poderosa de las finanzas explicada con una moneda.', 8, ['Finanzas', 'Explicación']),
    I('d2', 'La burbuja de los tulipanes', 'Cuando una flor costaba más que una casa en Ámsterdam.', 10, ['Historia', 'Burbujas']),
    I('d3', 'Cómo gana dinero una app gratuita', 'Anuncios, datos, suscripciones y el modelo freemium.', 9, ['Tecnología', 'Negocios']),
    I('d4', 'Por qué todo sube de precio: la inflación explicada', 'Del pan a la vivienda, qué hay detrás de los precios.', 10, ['Economía', 'Explicación']),
    I('d5', 'De garaje a gigante: la empresa que empezó con 100 dólares', 'Decisiones, errores y suerte en una historia de crecimiento.', 12, ['Emprendimiento', 'Historia']),
    I('d6', 'El psicólogo del supermercado', 'Cómo está diseñada una tienda para que compres más.', 8, ['Marketing', 'Psicología']),
    I('d7', 'Qué es realmente el dinero', 'De las conchas al dinero digital: confianza convertida en papel.', 11, ['Economía', 'Historia']),
    I('d8', 'El primer millón de un vendedor ambulante', 'Una historia de constancia, márgenes y reinversión.', 9, ['Emprendimiento', 'Historia real']),
  ]},
  { id: 'psicologia', icon: 'brain', color: '#ec4899', name: 'Psicología y hábitos', desc: 'Mente, conducta y pequeños cambios con gran impacto.', ideas: [
    I('p1', 'Qué hace tu cerebro mientras duermes', 'Limpieza, memoria y sueños: el turno de noche del cerebro.', 9, ['Cerebro', 'Sueño']),
    I('p2', 'Por qué procrastinamos (y cómo dejar de hacerlo)', 'Emociones, recompensas y trucos que funcionan.', 10, ['Hábitos', 'Productividad']),
    I('p3', 'La regla de los dos minutos', 'Cómo los hábitos diminutos construyen cambios enormes.', 7, ['Hábitos', 'Método']),
    I('p4', 'El efecto Dunning-Kruger', 'Por qué quien menos sabe a veces está más seguro.', 8, ['Sesgos', 'Mente']),
    I('p5', 'La dopamina no es placer: es expectativa', 'El químico del deseo y cómo lo explotan las pantallas.', 9, ['Cerebro', 'Tecnología']),
    I('p6', 'Cómo se forma un recuerdo', 'De la experiencia al hipocampo y de ahí a la memoria de largo plazo.', 10, ['Memoria', 'Ciencia']),
    I('p7', 'El experimento del malvavisco', 'Autocontrol, recompensas y lo que de verdad demostró.', 8, ['Experimentos', 'Niñez']),
    I('p8', 'La soledad en la era más conectada', 'Por qué tener mil contactos no basta.', 10, ['Sociedad', 'Emociones']),
  ]},
  { id: 'primera-persona', icon: 'user', color: '#f97316', name: 'Historias en primera persona', desc: 'Relatos narrados por quien los vivió.', ideas: [
    I('f1', 'Fui farero durante un invierno entero', 'Soledad, tormentas y una luz que no podía apagarse.', 10, ['Narración', 'Soledad']),
    I('f2', 'Mi primer día como controlador aéreo', 'Pantallas, voces y cientos de vidas en el aire.', 9, ['Trabajo', 'Tensión']),
    I('f3', 'Viví un año sin teléfono móvil', 'Lo que perdí, lo que gané y lo que no esperaba.', 8, ['Experimento', 'Tecnología']),
    I('f4', 'Crucé el Atlántico en un velero de 9 metros', 'Treinta días de mar, calma y miedo.', 12, ['Aventura', 'Mar']),
    I('f5', 'Soy el último relojero de mi pueblo', 'Un oficio que se apaga y las historias que guarda cada reloj.', 8, ['Oficios', 'Nostalgia']),
    I('f6', 'Trabajé de noche en un hospital', 'Lo que pasa cuando la ciudad duerme y alguien vela.', 10, ['Trabajo', 'Hospital']),
    I('f7', 'Así perdí todo y volví a empezar', 'Una caída, una decisión y el largo camino de vuelta.', 11, ['Superación', 'Vida real']),
    I('f8', 'El verano que trabajé en un circo', 'Lona, viajes y gente extraordinaria.', 9, ['Aventura', 'Recuerdos']),
  ]},
  { id: 'cuentos', icon: 'book', color: '#a855f7', name: 'Cuentos y relatos', desc: 'Ficción, fábulas y relatos para escuchar.', ideas: [
    I('t1', 'El reloj que adelantaba los días felices', 'Un relojero recibe un encargo imposible.', 9, ['Fantasía', 'Fábula']),
    I('t2', 'La niña que coleccionaba sonidos', 'Un frasco para cada sonido y uno que nunca debió abrir.', 8, ['Fantasía', 'Infantil']),
    I('t3', 'El último tren de la estación vacía', 'Un pasajero sube a un tren que no aparece en ningún horario.', 10, ['Misterio', 'Relato']),
    I('t4', 'El zorro que quería ser farolero', 'Una fábula sobre la luz que cada uno lleva dentro.', 7, ['Fábula', 'Animales']),
    I('t5', 'La ciudad donde llovía hacia arriba', 'Un cartógrafo intenta dibujar el lugar más extraño del mundo.', 9, ['Fantasía', 'Viaje']),
    I('t6', 'El robot que aprendió a cuidar un jardín', 'Un mundo vacío, una semilla y una máquina paciente.', 10, ['Ciencia ficción', 'Ternura']),
    I('t7', 'La posada al final del camino', 'Cada viajero paga con una historia.', 12, ['Fantasía', 'Historias']),
    I('t8', 'El faro que guiaba a los barcos perdidos en el tiempo', 'Un farero recibe navíos de otros siglos.', 11, ['Fantasía', 'Mar']),
  ]},
  { id: 'documental', icon: 'film', color: '#ef4444', name: 'Documental y vida real', desc: 'Lugares, oficios y realidades del mundo actual.', ideas: [
    I('v1', 'Un día en el mercado de pescado más grande del mundo', 'Madrugadas, subastas y toneladas de hielo.', 10, ['Lugares', 'Oficios']),
    I('v2', 'La vida en la estación más remota de la Antártida', 'Seis meses de noche y treinta personas.', 12, ['Extremo', 'Ciencia']),
    I('v3', 'Cómo llega el café desde la planta hasta tu taza', 'Cosecha, tueste y viaje de un grano.', 9, ['Proceso', 'Alimentación']),
    I('v4', 'Los pueblos que se quedan vacíos', 'Despoblación rural y quienes deciden quedarse.', 10, ['Sociedad', 'Rural']),
    I('v5', 'Dentro de un centro de datos', 'Dónde vive internet y cuánto consume.', 9, ['Tecnología', 'Infraestructura']),
    I('v6', 'Los últimos nómadas del desierto', 'Rutas, camellos y un modo de vida milenario.', 11, ['Culturas', 'Desierto']),
    I('v7', 'Qué pasa con tu basura después de tirarla', 'Camiones, plantas de reciclaje y vertederos.', 8, ['Medio ambiente', 'Proceso']),
    I('v8', 'Un año en la vida de un viñedo', 'Poda, flor, vendimia y vino.', 10, ['Campo', 'Estaciones']),
  ]},
];

export function findIdea(ideaId) {
  for (const c of categories) { const i = c.ideas.find(x => x.id === ideaId); if (i) return { ...i, categoryId: c.id, categoryName: c.name }; }
  return null;
}
