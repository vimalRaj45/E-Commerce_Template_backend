export interface VerifiedPhonePayload {
  countryCode: string;
  phoneNumber: string;
  fullPhone: string;
}

export async function verifyPhoneEmailUrl(userJsonUrl: string): Promise<VerifiedPhonePayload> {
  let parsed: URL;
  try {
    parsed = new URL(userJsonUrl);
  } catch {
    throw new Error('Invalid Phone.Email URL');
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'user.phone.email') {
    throw new Error('Untrusted Phone.Email host');
  }

  const res = await fetch(parsed.toString());
  if (!res.ok) {
    throw new Error('Failed to fetch verified phone details from Phone.Email');
  }

  const data = (await res.json()) as {
    user_country_code?: string;
    user_phone_number?: string;
  };

  if (!data.user_phone_number) {
    throw new Error('Phone number missing in Phone.Email response');
  }

  const countryCode = data.user_country_code || '+91';
  const phoneNumber = data.user_phone_number;
  return {
    countryCode,
    phoneNumber,
    fullPhone: `${countryCode}${phoneNumber}`,
  };
}
