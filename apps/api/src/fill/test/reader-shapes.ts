import { ASHBY_CSS, ASHBY_LIVE } from './ashby-live';
import { form } from './forms';

const row = (name: string, html: string) =>
  `<div data-row=${name}>${html}</div>`;

/** One page of question shapes the reader must get right; each is a row so a spec can find its field. */
export const SHAPES: string =
  ASHBY_CSS +
  '<style>.req::after{content:"*"}.opt::after{content:"(optional)"}.hid::after{content:"*";display:none}.vis::after{content:"*";visibility:hidden}.op0::after{content:"*";opacity:0}.clr::after{content:"*";color:transparent}.fs0::after{content:"*";font-size:0}.off::after{content:"*";position:absolute;left:-9999px}.clp::after{content:"*";position:absolute;clip-path:inset(50%)}.clk::after{content:"*";position:absolute;clip:rect(0 0 0 0)}.abs::after{content:"*";position:absolute}.ok0::after{content:"*";color:oklch(0.5 0.1 20 / 0)}.ab9::after{content:"*";position:absolute;top:-9999px}.rz::after{content:"*";position:relative;top:-4px;left:-2px}</style>' +
  form(
    // A CSS star on a field's own label or legend marks it, inside Ashby's question container.
    row(
      'o3b',
      '<div data-field-path=o3bq><label for=o3b class=req>City</label><input id=o3b name=o3b></div>',
    ) +
      row(
        'o3c',
        '<div data-field-path=o3cq><fieldset><legend class=req>Shift</legend><label><input type=radio name=o3c value=d>Day</label><label><input type=radio name=o3c value=n>Night</label></fieldset></div>',
      ) +
      row(
        'o3o',
        '<div data-field-path=o3oq><label for=o3o class=opt>Nickname</label><input id=o3o name=o3o></div>',
      ) +
      row('o3n', '<label for=o3n>Pronouns</label><input id=o3n name=o3n>') +
      // Ashby's title over a text field and its description: the description, the closer text before the field, names it.
      row(
        'o1',
        '<div data-field-path=o1q><label for=o1q>Preferred name</label><p>As you would like to be called</p><input name=o1></div>',
      ) +
      row(
        'o2',
        '<h4>About you</h4><div><input name=o2 placeholder=Nickname></div>',
      ) +
      row(
        'o3',
        '<div data-field-path=o3q><label class=req for=o3q>Country</label><div><input name=o3 placeholder="Start typing..."></div></div>',
      ) +
      row(
        'o4',
        '<div><label for=q4>Authorized?</label><div id=q4><button type=button>Yes</button><button type=button>No</button></div><input type=hidden name=q4 required><span><input name=o4 placeholder=Notes></span></div>',
      ) +
      row(
        'o5',
        '<div data-field-path=o5q><label class=req for=o5q>Orphan question</label><div role=radiogroup aria-labelledby=h5><span id=h5>Aria question</span><label><input type=radio name=o5 value=a>A</label><label><input type=radio name=o5 value=b>B</label></div></div>',
      ) +
      // A legend names the group even under a starred Ashby title (its `for` naming its own container), which neither names nor marks it.
      row(
        'o5l',
        '<div data-field-path=o5lq><label class=req for=o5lq>Orphan above</label><fieldset><legend>Legend q</legend><label><input type=radio name=o5l value=a>A</label><label><input type=radio name=o5l value=b>B</label></fieldset></div>',
      ) +
      // A section label over a question with text of its own: the question's text names it, not the section's label.
      row(
        'x1v',
        '<div><label>Voluntary Self-Identification</label><div><span>Are you a protected veteran?</span><ul><li><label><input type=radio name=x1v value=y>Yes</label></li><li><label><input type=radio name=x1v value=n>No</label></li></ul></div></div>',
      ) +
      row(
        'x1a',
        '<div><label>Work eligibility</label><p>Do you need a visa?</p><div><input type=radio id=x1a1 name=x1a value=y><label for=x1a1>Yes</label><input type=radio id=x1a2 name=x1a value=n><label for=x1a2>No</label></div></div>',
      ) +
      row(
        'x1c',
        '<div><label>Background</label><p>Which languages do you speak?</p><div><label><input type=checkbox name=x1c value=en>English</label><label><input type=checkbox name=x1c value=fr>French</label><label><input type=checkbox name=x1c value=de>German</label></div></div>',
      ) +
      // A section label whose `for` names no element, outside Ashby's own container, is no title: the question's text names it.
      row(
        'y1v',
        '<div><label for=y1eeo>Voluntary Self-Identification</label><div><span>Are you a protected veteran?</span><ul><li><label><input type=radio name=y1v value=y>Yes</label></li><li><label><input type=radio name=y1v value=n>No</label></li></ul></div></div>',
      ) +
      row(
        'y1d',
        '<div><label for=y1deeo>Voluntary Self-Identification</label><div><span>Do you have a disability?</span><ul><li><label><input type=checkbox name=y1d value=y>Yes, I have a disability</label></li><li><label><input type=checkbox name=y1d value=n>No, I do not have a disability</label></li></ul></div></div>',
      ) +
      // An Ashby title over a group keeps the question text below it for the voluntary words.
      row(
        'z1v1',
        '<div data-field-path=z1v1q><fieldset><label for=z1v1q>Self-identification</label><div><p>Are you a protected veteran?</p></div><div><input type=radio id=z1v1a name=z1v1 value=y><label for=z1v1a>Yes</label></div><div><input type=radio id=z1v1b name=z1v1 value=n><label for=z1v1b>No</label></div></fieldset></div>',
      ) +
      row(
        'z1v3',
        '<div data-field-path=z1v3q><label for=z1v3q>Voluntary Self-Identification</label><div><span>Do you have a disability?</span><label><input type=checkbox name=z1v3 value=y>Yes</label><label><input type=checkbox name=z1v3 value=n>No</label></div></div>',
      ) +
      // Not Ashby, but its data-field-path equals the label's for: read as Ashby's title.
      row(
        'z1v13',
        '<div data-field-path=z1sec><label for=z1sec>Voluntary Self-Identification</label><div><span>Are you Hispanic or Latino?</span><label><input type=radio name=z1v13 value=y>Yes</label><label><input type=radio name=z1v13 value=n>No</label></div></div>',
      ) +
      // A description longer than the attributes' room past Ashby's long radio ids keeps its last words.
      row(
        'z1vl',
        '<div data-field-path=z1vlq><label for=z1vlq>Self-identification</label><p>Please read the definitions below carefully before you answer. Please read the definitions below carefully before you answer. Please read the definitions below carefully before you answer. Do you identify as a protected veteran?</p><div><input type=radio id=84aa6865-875f-46f1-b621-1da6afc051d3_da99b6c3-04cf-4e6a-bcf0-81e3cea5663c-labeled-radio-0 name=z1vl value=y><label for=84aa6865-875f-46f1-b621-1da6afc051d3_da99b6c3-04cf-4e6a-bcf0-81e3cea5663c-labeled-radio-0>Yes</label><input type=radio id=84aa6865-875f-46f1-b621-1da6afc051d3_da99b6c3-04cf-4e6a-bcf0-81e3cea5663c-labeled-radio-1 name=z1vl value=n><label for=84aa6865-875f-46f1-b621-1da6afc051d3_da99b6c3-04cf-4e6a-bcf0-81e3cea5663c-labeled-radio-1>No</label></div></div>',
      ) +
      // The same past a 120-character radio id: neither the id nor the description's last words are cut.
      row(
        'z1vm',
        `<div data-field-path=z1vmq><label for=z1vmq>Self-identification</label><p>Please read the definitions below carefully before you answer. Please read the definitions below carefully before you answer. Please read the definitions below carefully before you answer. Do you identify as a protected veteran?</p><div><input type=radio id=${'c'.repeat(111)}-choice-0 name=z1vm value=y><label for=${'c'.repeat(111)}-choice-0>Yes</label><input type=radio id=${'c'.repeat(111)}-choice-1 name=z1vm value=n><label for=${'c'.repeat(111)}-choice-1>No</label></div></div>`,
      ) +
      // A voluntary word at the start of a long description is read whole: nothing cuts the question's head.
      row(
        'z1vn',
        `<div data-field-path=z1vnq><label for=z1vnq>Self-identification</label><p>Do you identify as transgender? What is your gender? ${'This answer is private and never used in hiring decisions. '.repeat(4)}</p><div><input type=radio id=z1vn-0 name=z1vn value=y><label for=z1vn-0>Yes</label><input type=radio id=z1vn-1 name=z1vn value=n><label for=z1vn-1>No</label><input type=radio id=z1vn-2 name=z1vn value=d><label for=z1vn-2>Decline</label></div></div>`,
      ) +
      // A short question that is the keyword alone, past an id that fills attrs' 300 characters: the space before it stays.
      row(
        'z1vo',
        `<div data-field-path=z1voq><label for=z1voq>Self-identification</label><p>Gender</p><div><input type=radio id=${'d'.repeat(300)} name=z1vo value=y><label for=${'d'.repeat(300)}>Yes</label><input type=radio id=${'e'.repeat(300)} name=z1vo value=n><label for=${'e'.repeat(300)}>No</label></div></div>`,
      ) +
      // Another control between an orphan label and the field (a select, a textarea, a custom combobox) means the label
      // may be that control's: the field keeps its placeholder.
      row(
        'z2s',
        '<div data-field-path=z2sq><label for=z2sq>Q</label><select name=z2s><option>a</option></select><div><input name=z2sx placeholder=Ph></div></div>',
      ) +
      row(
        'z2t',
        '<div data-field-path=z2tq><label for=z2tq>Q</label><textarea name=z2t></textarea><div><input name=z2tx placeholder=Ph></div></div>',
      ) +
      row(
        'z2c',
        '<div data-field-path=z2cq><label for=z2cq>Q</label><div role=combobox tabindex=0></div><div><input name=z2cx placeholder=Ph></div></div>',
      ) +
      // Ashby's signature needs a `for` that names something and names no element: an empty `for` over an empty path,
      // or a `for` naming the container's own id, is no title, and the section label names no field.
      row(
        'z4e',
        '<div data-field-path=""><label for="">Section</label><p>Real question</p><div><input name=z4e></div></div>',
      ) +
      row(
        'z4i',
        '<div data-field-path=z4ip id=z4ip><label for=z4ip>Section</label><p>Real question</p><div><input name=z4i></div></div>',
      ) +
      // A hidden orphan label marks nothing, Ashby's title or not.
      row(
        'y3',
        '<div><label class=req style=display:none>Hidden title</label><div><input name=y3 placeholder=P3></div></div>',
      ) +
      row(
        'y3a',
        '<div data-field-path=y3aq><label class=req for=y3aq style=display:none>Hidden title</label><div><input name=y3a placeholder=P3a></div></div>',
      ) +
      row(
        'y3c',
        '<div><label class=req style=display:none>Hidden</label><label><input type=checkbox name=y3c>I agree</label></div>',
      ) +
      // A star drawn by CSS but hidden marks nothing.
      row(
        'x3d',
        '<label for=x3d class=hid>Hidden star</label><input id=x3d name=x3d>',
      ) +
      row(
        'x3v',
        '<label for=x3v class=vis>Invisible star</label><input id=x3v name=x3v>',
      ) +
      // A required custom control between an orphan label and an unnamed field may own the label.
      row(
        'ar1',
        '<div data-field-path=ar1q><label for=ar1q>Custom q</label><div role=listbox aria-required=true></div><div><input name=ar1 placeholder=Ph></div></div>',
      ) +
      row(
        'o7a',
        '<div><label>Address line</label><input name=o7a><input name=o7b></div>',
      ) +
      row(
        'o8',
        '<div data-field-path=o8q><input name=o8 placeholder=Code><label for=o8q>Later text</label></div>',
      ) +
      row(
        'o9',
        '<div data-field-path=o9q><label>First</label><label for=o9q>Second</label><div><input name=o9></div></div>',
      ) +
      row(
        'g1',
        '<div><p>Pick one</p><label for=g1a>Alpha</label><input type=radio id=g1a name=g1 value=a><label for=g1b>Beta</label><input type=radio id=g1b name=g1 value=b></div>',
      ) +
      // A group with no text of its own and no question over it is named by its title.
      row(
        'g2',
        '<div><input type=radio name=g2 value=a title="Pick a size"><input type=radio name=g2 value=b title="Pick a size"></div>',
      ) +
      // An Ashby title over a group with no text of its own names it, though main's fallback found nothing.
      row(
        'g3',
        '<div data-field-path=g3q><label for=g3q>Gender?</label><div><div><div><label><input type=radio name=g3 value=f>Female</label></div><div><label><input type=radio name=g3 value=m>Male</label></div></div></div></div>',
      ) +
      row(
        'ta3',
        '<div data-field-path=ta3q><label for=ta3q>Sibling question</label><div><button type=button>Go</button></div><div><input role=combobox name=ta3 placeholder=Pick><button type=button>v</button></div></div>',
      ) +
      row(
        'ta5',
        '<div><label for=ta5q>Search jobs</label><input id=ta5q type=search role=combobox aria-autocomplete=list name=ta5></div>',
      ) +
      row(
        'ta7',
        '<div data-field-path=ta7q><label for=ta7q>Region</label><div><input id=ta7q type=search role=combobox aria-autocomplete=list name=ta7></div></div>',
      ) +
      row(
        'ta6',
        '<div data-field-path=ta6q><label for=ta6q>Free box</label><div><input name=ta6 aria-autocomplete=list placeholder=Pick></div></div>',
      ) +
      row(
        'ta4',
        '<div data-field-path=ta4q><label for=ta4q>Work email</label><div><input type=email role=combobox aria-autocomplete=list name=ta4 placeholder=Mail></div></div>',
      ) +
      row(
        'c6',
        '<div><label>Privacy notice</label><label><input type=checkbox name=c6>I agree</label></div>',
      ) +
      row(
        'c6b',
        '<div><label>Do you consent?</label><label><input type=checkbox name=c6b>I do</label></div>',
      ) +
      row(
        'c10',
        '<div><label>Privacy notice *</label><label><input type=checkbox name=c10>I agree</label></div>',
      ) +
      // Outside Ashby's container a lone box reads as on main: its option text, whatever star sits on the label before it.
      row(
        'c11',
        '<div><label>Privacy notice <span>*</span></label><label for=c11>I agree</label><input type=checkbox id=c11 name=c11></div>',
      ) +
      // Inside Ashby's question container a lone checkbox reads its title and the option agreed to.
      row(
        'c6a',
        '<div data-field-path=c6aq><label for=c6aq>Privacy notice</label><label><input type=checkbox name=c6a>I agree</label></div>',
      ) +
      row(
        'c6ba',
        '<div data-field-path=c6baq><label for=c6baq>Do you consent?</label><label><input type=checkbox name=c6ba>I do</label></div>',
      ) +
      row(
        'c10a',
        '<div data-field-path=c10aq><label for=c10aq>Privacy notice *</label><label><input type=checkbox name=c10a>I agree</label></div>',
      ) +
      // Outside Ashby's question container every field reads as on main.
      row(
        'p1',
        `<div><label>About you</label><div><input id=${'v'.repeat(320)} name=p1 title="Your pronouns"></div></div>`,
      ) +
      row(
        'p2',
        '<div><label>Contact</label><div><input name=p2 placeholder="Phone"></div></div>',
      ) +
      row(
        'p3',
        '<div><label class=req>Cover letter</label><div><textarea name=p3></textarea></div></div>',
      ) +
      row(
        'p4',
        '<label for=p4 class=op0>Nickname</label><input id=p4 name=p4>',
      ) +
      row(
        'p5',
        '<fieldset><legend>Size</legend><label class=req><input type=radio name=p5 value=s>Small</label><label><input type=radio name=p5 value=l>Large</label></fieldset>',
      ) +
      row(
        'p7',
        '<fieldset><legend class=req>Shift</legend><label><input type=radio name=p7 value=d>Day</label><label><input type=radio name=p7 value=n>Night</label></fieldset>',
      ) +
      // A field outside every question container is not under the Ashby title of a sibling container.
      row(
        'p8',
        '<div><div data-field-path=p8q><label for=p8q>Title</label></div><div><input name=p8 placeholder=Ph></div></div>',
      ) +
      // Inside Ashby's question container a CSS star counts only when it can be seen.
      row(
        'sd',
        '<div data-field-path=sdq><label for=sd class=hid>Name d</label><input id=sd name=sd></div>',
      ) +
      row(
        'sv',
        '<div data-field-path=svq><label for=sv class=vis>Name v</label><input id=sv name=sv></div>',
      ) +
      row(
        'so',
        '<div data-field-path=soq><label for=so class=op0>Name o</label><input id=so name=so></div>',
      ) +
      row(
        'sc',
        '<div data-field-path=scq><label for=sc class=clr>Name c</label><input id=sc name=sc></div>',
      ) +
      row(
        'sf',
        '<div data-field-path=sfq><label for=sf class=fs0>Name f</label><input id=sf name=sf></div>',
      ) +
      row(
        'sx',
        '<div data-field-path=sxq><label for=sx class=off>Name x</label><input id=sx name=sx></div>',
      ) +
      row(
        'sp',
        '<div data-field-path=spq><label for=sp class=clp>Name p</label><input id=sp name=sp></div>',
      ) +
      row(
        'sk',
        '<div data-field-path=skq><label for=sk class=clk>Name k</label><input id=sk name=sk></div>',
      ) +
      // A shown star placed absolutely, far down a long form, still marks.
      row(
        'sa',
        '<div data-field-path=saq><label for=sa class=abs>Name a</label><input id=sa name=sa></div>',
      ) +
      // A star on one option's label marks no group, inside Ashby's question container.
      row(
        'sg',
        '<div data-field-path=sgq><fieldset><legend>Size</legend><label class=req><input type=radio name=sg value=s>Small</label><label><input type=radio name=sg value=l>Large</label></fieldset></div>',
      ) +
      // A label in Ashby's container whose `for` names neither an element nor that container is no title.
      row(
        'a1',
        '<div data-field-path=a1y><label for=a1x>Other</label><div><input name=a1 placeholder=Ph></div></div>',
      ) +
      // A button deeper in a typeahead's box belongs to another control and stops the walk.
      row(
        'tb',
        '<div data-field-path=tbq><label for=tbq>Q</label><div><input role=combobox name=tb placeholder=Pick><button type=button>v</button><span><button type=button>Other</button></span></div></div>',
      ) +
      // Ashby's title over a typeahead with a long id keeps the field's own placeholder for the voluntary words.
      row(
        'z1vr',
        `<div data-field-path=z1vrq><label for=z1vrq>Self-identification</label><div><input role=combobox id=${'r'.repeat(320)} name=z1vr placeholder=Race><button type=button>v</button></div></div>`,
      ) +
      row(
        'q1',
        '<div><label for=hx>Secret token</label><input type=hidden id=hx><div><input name=q1 placeholder=Visible></div></div>',
      ) +
      row(
        'q2',
        '<div><label>Required fields are marked *</label><div><input name=q2 placeholder=Nickname></div></div>',
      ) +
      row('p9', '<label for=p9 class=req>City</label><input id=p9 name=p9>') +
      row(
        'p6',
        '<div><label>Terms</label><label><input type=checkbox name=p6>I accept</label></div>',
      ) +
      row(
        'c8',
        '<div><label for=zz>Terms</label><label><input type=checkbox name=c8>I accept</label></div>',
      ) +
      row(
        'c9',
        '<div><label><input type=checkbox name=c9>Send me updates</label></div>',
      ) +
      // Outside Ashby's container two checkboxes read as on main: the label before them.
      // Inside Ashby's container two checkboxes keep the title alone (no lone-box join).
      row(
        'c7a',
        '<div data-field-path=c7aq><label for=c7aq>Interests</label><label><input type=checkbox name=c7a value=a>Art</label><label><input type=checkbox name=c7a value=b>Music</label></div>',
      ) +
      // The taken set holds main's labels: an Ashby group's own text, not its title, keeps an outside field off that text.
      row(
        't1',
        '<div data-field-path=t1q><label for=t1q>About you</label><div><p>Choose one</p><label><input type=radio name=t1 value=a>A</label><label><input type=radio name=t1 value=b>B</label></div></div>',
      ) +
      row(
        't1b',
        '<div><label>Choose one</label><input name=t1b placeholder=P3></div>',
      ) +
      row(
        't1c',
        '<div><label>About you</label><input name=t1c placeholder=P4></div>',
      ) +
      // A title from a neighbouring container names no field of this one.
      row(
        't2',
        '<div><div data-field-path=t2aq><label for=t2aq>Sibling title</label></div><div data-field-path=t2bq><div><input name=t2 placeholder=Own></div></div></div>',
      ) +
      // An Ashby title's star counts only when seen; a slightly raised star is still seen.
      row(
        'k1',
        '<div data-field-path=k1q><label for=k1q class=ok0>Name</label><div><input name=k1 placeholder=Ph></div></div>',
      ) +
      row(
        'k2',
        '<div data-field-path=k2q><label for=k2q class=ab9>Name</label><div><input name=k2 placeholder=Ph></div></div>',
      ) +
      row(
        'k3',
        '<div data-field-path=k3q><label for=k3q class=rz>Name</label><div><input name=k3 placeholder=Ph></div></div>',
      ) +
      row(
        'c7',
        '<div><label>Interests</label><label><input type=checkbox name=c7 value=a>Art</label><label><input type=checkbox name=c7 value=b>Music</label></div>',
      ) +
      // A hidden input between an orphan label and an unnamed field is not another control.
      row(
        'o10',
        '<div data-field-path=o10q><label for=o10q>Hidden-gap question</label><input type=hidden name=h1><div><input name=o10 placeholder=Gap></div></div>',
      ) +
      row('ta1', ASHBY_LIVE.typeaheadRequired) +
      row('ta2', ASHBY_LIVE.typeaheadOptional) +
      row('rd1', ASHBY_LIVE.radio) +
      row('rd2', ASHBY_LIVE.consentRadio),
  );

/** Ashby's live Yes/No pair under the question path `name` (its path, `for=` and input name all follow). */
const yn = (name: string, html = ASHBY_LIVE.yesno) =>
  html.split('ffa8fd47-46f4-4545-a9e6-efcc6fec85d7').join(name);
/** The pair's own box (buttons and input), without Ashby's title. */
const ynBox = (name: string) => {
  const h = yn(name);
  return h.slice(
    h.indexOf('<div class="_container_1svni_28'),
    -'</div>'.length,
  );
};

const B = (t: string) => `<button type=button aria-pressed=false>${t}</button>`;
const HID = (name: string) => `<input type=hidden name=${name}>`;
/** An Ashby question whose box holds `buttons` and `input`. */
const np = (name: string, buttons: string, input: string) =>
  `<div data-field-path=${name}><label for=${name}>Question ${name}</label><div>${buttons}${input}</div></div>`;

/** Yes/No pairs and the button rows that are not one. Every button counts its clicks: a read must make none. */
export const YESNO: string =
  ASHBY_CSS +
  form(
    row('yn1', yn('yn1')) +
      row(
        'yn2',
        yn('yn2').replace(
          'aria-pressed="false" data-option="no"',
          'aria-pressed="true" data-option="no"',
        ),
      ) +
      // A button that lost its aria-pressed: no pair, so the question is listed for review.
      row(
        'yn4',
        yn('yn4').replace(
          ' aria-pressed="false" data-option="no"',
          ' data-option="no"',
        ),
      ) +
      // Outside Ashby's question container the pair reads as on main.
      row(
        'yn3',
        yn('yn3')
          .replace(' data-field-path="yn3"', '')
          .replace(
            'Do you have at least 8 years of operating software?',
            'Third question?',
          ),
      ) +
      // Ashby's title over a description keeps the description for the voluntary words.
      row(
        'yn5',
        `<div data-field-path=yn5><label class=ashby-application-form-question-title for=yn5>Self-identification</label><p>Are you a protected veteran?</p>${ynBox('yn5')}</div>`,
      ) +
      row(
        'yn6',
        yn('yn6')
          .replace(
            'Do you have at least 8 years of operating software?',
            'Are you a protected veteran?',
          )
          .replace('_required_f7cvd_91 ', ''),
      ) +
      // Outside Ashby's container a labelled button box beside a tabindex=-1 input is as on main: not read, not listed.
      row(
        'yn9',
        '<div><div aria-label="Outside question?"><button type=button>Yes</button><button type=button>No</button><input type=checkbox tabindex=-1 name=yn9 style=display:none></div></div>',
      ) +
      // A missed pair whose title carries a text star, with a description between it and the box.
      row(
        'yn10',
        '<div data-field-path=yn10><label for=yn10>Tenth question? *</label><p>Help</p><div><button type=button aria-pressed=false>Yes</button><button type=button>No</button><input type=checkbox tabindex=-1 name=yn10 style=display:none></div></div>',
      ) +
      // A toolbar's pressed buttons with no input of their own, or beside a text field, are no pair.
      row(
        'tb1',
        '<div data-field-path=tb1><label for=tb1>Notes</label><div><button type=button aria-pressed=false>Bold</button><button type=button aria-pressed=false>Italic</button></div></div>',
      ) +
      row(
        'tb2',
        '<div data-field-path=tb2><div><button type=button aria-pressed=false>Bold</button><button type=button aria-pressed=false>Italic</button><input name=t2 placeholder=Body><input type=hidden name=h2></div></div>',
      ) +
      // A hidden input after its box of buttons (its parent holds a help link too), required by its own flag.
      row(
        'yn7',
        '<div data-field-path=yn7><label for=yn7>Seventh?</label><a href=#help>Help</a><div><button type=button aria-pressed=false>Yes</button><button type=button aria-pressed=true>No</button></div><input type=hidden name=yn7 required></div>',
      ) +
      // A legend over the pair names it, over the description between them.
      row(
        'yn8',
        '<div data-field-path=yn8><fieldset><legend>Legend question</legend><p>Its description</p><div><button type=button aria-pressed=false>Yes</button><button type=button aria-pressed=false>No</button><input type=hidden name=yn8></div></fieldset></div>',
      ) +
      // No pair: a button that says nothing of being pressed, or is not shown; 1 or 5 buttons; an input the page hides
      // that is neither hidden nor tabindex=-1, or is disabled, or a textarea; a shown tabindex=-1 checkbox (a checkbox).
      row(
        'np1',
        np('np1', `${B('Yes')}<button type=button>No</button>`, HID('np1')),
      ) +
      row(
        'np2',
        np(
          'np2',
          `${B('Yes')}<button type=button aria-pressed=false style=display:none>No</button>`,
          HID('np2'),
        ),
      ) +
      row('np3', np('np3', B('Yes'), HID('np3'))) +
      row(
        'np4',
        np('np4', ['A', 'B', 'C', 'D', 'E'].map(B).join(''), HID('np4')),
      ) +
      row(
        'np5',
        np(
          'np5',
          `${B('Yes')}${B('No')}`,
          '<input type=checkbox name=np5 style=display:none>',
        ),
      ) +
      row(
        'np6',
        np(
          'np6',
          `${B('Yes')}${B('No')}`,
          '<input type=hidden name=np6 disabled>',
        ),
      ) +
      row(
        'np7',
        np(
          'np7',
          `${B('Yes')}${B('No')}`,
          '<input type=checkbox tabindex=-1 name=np7>',
        ),
      ) +
      row(
        'np8',
        np(
          'np8',
          `${B('Yes')}${B('No')}`,
          '<textarea tabindex=-1 name=np8 style=display:none></textarea>',
        ),
      ),
  )
    .split('<button ')
    .join(
      '<button onclick="this.dataset.clicks=(+(this.dataset.clicks||0))+1" ',
    );
