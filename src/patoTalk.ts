import { sfx, speak } from './sound';
import type { Lang, UiLang } from './types';

/**
 * Pato Ventura habla: comentarios infantiles y positivos que dice en voz alta
 * la mascota, en el idioma de la interfaz (es/eu). Las frases se agrupan por
 * contexto para que encajen según lo que está pasando en la app.
 *
 * Se usa la síntesis de voz del navegador (Web Speech API / Maider en euskera);
 * si no hay voz disponible, el comentario sigue apareciendo en la burbuja.
 */

export type PatoContext =
  | 'hello'
  | 'cheer'
  | 'encourage'
  | 'rest'
  | 'curious'
  | 'drag';

interface PatoLine {
  es: string;
  eu: string;
}

const LINES: Record<PatoContext, PatoLine[]> = {
  hello: [
    { es: '¡Cuac, cuac! ¡Hola, amiguito!', eu: 'Kuak, kuak! Kaixo, laguntxoa!' },
    { es: '¡Qué gusto verte! ¿Leemos juntos?', eu: 'Ze pozik nago zurekin! Irakurriko dugu elkarrekin?' },
    { es: '¡Hola! Soy Pato Ventura, tu guía de lectura.', eu: 'Kaixo! Pato Ventura naiz, zure irakurketa-gida.' },
  ],
  cheer: [
    { es: '¡Lo lograste! ¡Eres un campeón!', eu: 'Lortu duzu! Txapelduna zara!' },
    { es: '¡Muy bien! Sigue así, cuac.', eu: 'Oso ondo! Segi horrela, kuak.' },
    { es: '¡Genial! Cada vez lees mejor.', eu: 'Bikain! Gero eta hobeto irakurtzen duzu.' },
    { es: '¡Bravo! Pato Ventura está orgulloso.', eu: 'Ongi! Pato Ventura harro dago.' },
  ],
  encourage: [
    { es: 'No pasa nada, ¡leyendo se aprende!', eu: 'Ez da ezer gertatzen, irakurriz ikasten da!' },
    { es: '¡Tú puedes! Inténtalo otra vez.', eu: 'Ahal duzu! Saiatu berriro.' },
    { es: 'Tranquilo, vamos despacito juntos.', eu: 'Lasai, poliki-poliki elkarrekin.' },
    { es: 'Cada intento te acerca más. ¡Adelante!', eu: 'Saiakera bakoitzak gertuago jartzen zait. Aurrera!' },
  ],
  rest: [
    { es: '¡Buen trabajo! Descansa un poquito.', eu: 'Lan ona! Atseden hartu pixka bat.' },
    { es: 'Ya llevas muchas estrellas. ¡Bravo!', eu: 'Izar asko dituzu dagoeneko. Ongi!' },
    { es: 'Respira hondo como yo. ¡Aaaaah!', eu: 'Hartu arnasa sakon nire bezala. Aaaa!' },
  ],
  curious: [
    { es: '¿Sabías que los patos nadan muy bien?', eu: 'Badakigu ahateek oso ondo igeri egiten dutela?' },
    { es: '¡Las palabras esconden sonidos mágicos!', eu: 'Hitzetan soinu magikoak ezkutatzen dira!' },
    { es: 'Cada letra tiene su propia voz. ¡Escúchala!', eu: 'Letra bakoitzak bere ahotsa du. Entzun ezazu!' },
  ],
  drag: [
    { es: '¡Cuac! ¿A dónde me llevas?', eu: 'Kuak! Nora eramaten nazu?' },
    { es: '¡Vuela conmigo! Cuac, cuac.', eu: 'Hegan nirekin! Kuak, kuak.' },
    { es: '¡Me muevo como un patito! ¡Cuac!', eu: 'Ahate txiki bat bezala mugitzen naiz! Kuak!' },
    { es: '¡Eeeeh! ¡Qué divertido ir por aquí!', eu: 'Eee! Ze dibertigarria hona etortzea!' },
  ],
};

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

/**
 * Hace que Pato Ventura diga un comentario en voz alta y devuelve el texto
 * para mostrarlo en su burbuja. Si `sound` está apagado o no hay voz, la
 * frase solo aparece escrita. En modo calm no emite sonido (respeta el perfil).
 */
export function patoSay(
  context: PatoContext,
  opts: { ui: UiLang; sound: boolean; calm?: boolean; lang?: Lang; rate?: number },
): string {
  const line = pick(LINES[context] ?? LINES.hello);
  const text = opts.ui === 'eu' ? line.eu : line.es;
  if (opts.sound && !opts.calm) {
    sfx('quack', true);
    // El comentario se habla en el idioma de la interfaz (es/eu).
    const spokenLang: Lang = opts.lang ?? (opts.ui === 'eu' ? 'eu' : 'es');
    speak(text, spokenLang, true, opts.rate ?? 0.95);
  }
  return text;
}

/** Frase de saludo inicial al entrar en la pantalla principal. */
export function patoGreeting(ui: UiLang): string {
  const line = pick(LINES.hello);
  return ui === 'eu' ? line.eu : line.es;
}
