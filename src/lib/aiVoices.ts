export interface AiVoiceOption {
  id: string;
  name: string;
  tone: string;
  category: "Warm & Clear" | "Deep & Calm" | "Bright & Lively" | "Soft & Gentle";
}

export const ALL_AI_VOICES: AiVoiceOption[] = [
  { id: "Kore", name: "Kore", tone: "Warm & balanced", category: "Warm & Clear" },
  { id: "Aoede", name: "Aoede", tone: "Melodic & expressive", category: "Warm & Clear" },
  { id: "Sulafat", name: "Sulafat", tone: "Soothing audiobook", category: "Warm & Clear" },
  { id: "Despina", name: "Despina", tone: "Smooth & polished", category: "Warm & Clear" },
  { id: "Autonoe", name: "Autonoe", tone: "Natural conversational", category: "Warm & Clear" },
  { id: "Erinome", name: "Erinome", tone: "Articulate & crisp", category: "Warm & Clear" },
  { id: "Pulcherrima", name: "Pulcherrima", tone: "Clear diction", category: "Warm & Clear" },
  { id: "Achird", name: "Achird", tone: "Friendly & approachable", category: "Warm & Clear" },

  { id: "Charon", name: "Charon", tone: "Deep & informative", category: "Deep & Calm" },
  { id: "Fenrir", name: "Fenrir", tone: "Rich baritone", category: "Deep & Calm" },
  { id: "Orus", name: "Orus", tone: "Firm & measured", category: "Deep & Calm" },
  { id: "Alnilam", name: "Alnilam", tone: "Strong & resonant", category: "Deep & Calm" },
  { id: "Gacrux", name: "Gacrux", tone: "Mature & steady", category: "Deep & Calm" },
  { id: "Iapetus", name: "Iapetus", tone: "Grounded & clear", category: "Deep & Calm" },
  { id: "Umbriel", name: "Umbriel", tone: "Relaxed baritone", category: "Deep & Calm" },
  { id: "Algieba", name: "Algieba", tone: "Smooth & classic", category: "Deep & Calm" },
  { id: "Algenib", name: "Algenib", tone: "Deep textured", category: "Deep & Calm" },
  { id: "Rasalgethi", name: "Rasalgethi", tone: "Even nonfiction", category: "Deep & Calm" },
  { id: "Schedar", name: "Schedar", tone: "Composed rhythm", category: "Deep & Calm" },

  { id: "Puck", name: "Puck", tone: "Bright & upbeat", category: "Bright & Lively" },
  { id: "Zephyr", name: "Zephyr", tone: "Bright & smooth", category: "Bright & Lively" },
  { id: "Leda", name: "Leda", tone: "Light & clear", category: "Bright & Lively" },
  { id: "Laomedeia", name: "Laomedeia", tone: "Friendly & engaging", category: "Bright & Lively" },
  { id: "Sadachbia", name: "Sadachbia", tone: "Lively & warm", category: "Bright & Lively" },
  { id: "Zubenelgenubi", name: "Zubenelgenubi", tone: "Casual & natural", category: "Bright & Lively" },

  { id: "Callirrhoe", name: "Callirrhoe", tone: "Easy-going & smooth", category: "Soft & Gentle" },
  { id: "Enceladus", name: "Enceladus", tone: "Quiet & calm", category: "Soft & Gentle" },
  { id: "Sadaltager", name: "Sadaltager", tone: "Reflective & calm", category: "Soft & Gentle" },
  { id: "Vindemiatrix", name: "Vindemiatrix", tone: "Gentle & delicate", category: "Soft & Gentle" },
  { id: "Achernar", name: "Achernar", tone: "Soft & airy", category: "Soft & Gentle" },
];
