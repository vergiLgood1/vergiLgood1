export function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function fitText(value, maxLength) {
  const text = Array.from(String(value ?? ""));
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).join("")}…` : text.join("");
}

export function safeImageUrl(value) {
  if (!value) return "";

  if (value.startsWith("data:")) {
    return /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value)
      ? value
      : "";
  }

  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

export function renderSvgTemplate(template, values) {
  return template.replace(/\{\{([a-z0-9_]+)\}\}/g, (placeholder, key) => {
    if (!Object.hasOwn(values, key)) {
      throw new Error(`Missing value for SVG template placeholder: ${key}`);
    }
    return escapeXml(values[key]);
  });
}
