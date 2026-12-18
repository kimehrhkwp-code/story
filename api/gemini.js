const GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

function extractGroundingSources(apiResponse) {
  const candidate = apiResponse?.candidates?.[0];
  const metadata = candidate?.groundingMetadata;
  const chunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];

  const uniqueMap = new Map();
  for (const chunk of chunks) {
    const web = chunk?.web;
    if (web?.uri && /^https?:\/\//i.test(web.uri)) {
      if (!uniqueMap.has(web.uri)) {
        uniqueMap.set(web.uri, {
          url: web.uri,
          title: (web.title || '').trim() || web.uri,
        });
      }
    }
  }
  return Array.from(uniqueMap.values());
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      error: '허용되지 않은 요청 방식입니다. POST 요청만 사용할 수 있습니다.',
    });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      error:
        '서버에 Gemini API 키가 설정되지 않았습니다. 환경변수(GEMINI_API_KEY)를 확인해 주세요.',
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({
        error: '요청 본문 형식이 올바른 JSON이 아닙니다.',
      });
    }
  }

  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  const systemInstruction =
    typeof body?.systemInstruction === 'string' ? body.systemInstruction.trim() : '';
  const useGoogleSearch = body?.useGoogleSearch !== false;
  const rawTemp = typeof body?.temperature === 'number' ? body.temperature : 0.5;
  const temperature = Math.min(1.5, Math.max(0, Number.isFinite(rawTemp) ? rawTemp : 0.5));

  if (!prompt) {
    return res.status(400).json({
      error: '요청할 프롬프트 내용이 비어 있습니다.',
    });
  }

  if (prompt.length > 30000 || systemInstruction.length > 10000) {
    return res.status(400).json({
      error: '요청 내용이 너무 깁니다. 입력을 조금 줄여서 다시 시도해 주세요.',
    });
  }

  const payload = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      temperature,
    },
  };

  if (systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }

  if (useGoogleSearch) {
    payload.tools = [{ googleSearch: {} }];
  }

  let geminiResponse;
  try {
    geminiResponse = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return res.status(502).json({
      error: 'Gemini 서버와 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    });
  }

  if (!geminiResponse.ok) {
    let errorDetail = '';
    try {
      const errData = await geminiResponse.json();
      errorDetail = errData?.error?.message || '';
    } catch {
      // ignore parse failure
    }

    if (
      geminiResponse.status === 401 ||
      geminiResponse.status === 403 ||
      (geminiResponse.status === 400 && /api key|api_key_invalid/i.test(errorDetail))
    ) {
      return res.status(502).json({
        error: '서버에 설정된 Gemini API 키 인증에 실패했습니다. 관리자에게 문의해 주세요.',
      });
    }

    if (geminiResponse.status === 429) {
      return res.status(429).json({
        error: '요청이 너무 많아 일시적으로 제한되었습니다. 잠시 숨을 고른 뒤 다시 시도해 주세요.',
      });
    }

    return res.status(geminiResponse.status >= 500 ? 502 : 400).json({
      error: `이야기를 불러오는 중 AI 서버 오류가 발생했습니다. (코드: ${geminiResponse.status})`,
    });
  }

  const data = await geminiResponse.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();

  if (!text) {
    return res.status(502).json({
      error: 'AI 응답 내용이 비어 있습니다. 다시 한 번 요청해 주세요.',
    });
  }

  const sources = extractGroundingSources(data);
  return res.status(200).json({ text, sources });
}
