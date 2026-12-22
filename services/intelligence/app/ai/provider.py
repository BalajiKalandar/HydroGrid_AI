"""Optional server-side chat providers. No credentials or provider errors enter responses."""
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    provider: str = 'disabled'
    model: str = ''
    timeout: float = 15.0

    @classmethod
    def from_env(cls):
        provider = os.getenv('HG_LLM_PROVIDER', 'disabled')
        default_model = 'claude-sonnet-5-5' if provider == 'anthropic' else ''
        value = cls(provider, os.getenv('HG_LLM_MODEL', default_model),
                    float(os.getenv('HG_LLM_TIMEOUT_SECONDS', '15')))
        if value.provider not in {'disabled', 'openai', 'anthropic', 'openai_compatible'}:
            raise ValueError('Unsupported provider')
        if not 1 <= value.timeout <= 30:
            raise ValueError('Timeout must be 1..30 seconds')
        if value.provider != 'disabled' and not value.model.strip():
            raise ValueError('Model required')
        return value


def chat_model(settings):
    # Imports stay lazy: a no-LLM installation must keep every MVP feature working.
    common = dict(model=settings.model, timeout=settings.timeout, max_retries=0, max_tokens=1800)
    if settings.provider == 'anthropic':
        from langchain_anthropic import ChatAnthropic
        return ChatAnthropic(**common, api_key=os.environ['ANTHROPIC_API_KEY'])
    from langchain_openai import ChatOpenAI
    if settings.provider == 'openai':
        return ChatOpenAI(**common, api_key=os.environ['OPENAI_API_KEY'], base_url='https://api.openai.com/v1')
    if settings.provider == 'openai_compatible':
        return ChatOpenAI(**common, api_key=os.getenv('HG_LLM_API_KEY', 'local-no-key'),
                          base_url=os.environ['HG_LLM_BASE_URL'])
    raise ValueError('Provider disabled')
